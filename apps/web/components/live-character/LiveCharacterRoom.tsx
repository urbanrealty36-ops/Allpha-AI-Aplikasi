"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getBrowserSupabase } from "../../lib/supabase";
import {
  liveCharacterRequest, newClientEventId,
  type LiveCharacterDetail, type LiveCharacterEvent, type LiveCharacterSession,
} from "../../lib/live-character-api";
import type { LiveCharacterCapabilities } from "../spatial/LiveCharacterLayer";

const LiveCharacterCanvas = dynamic(() => import("../spatial/LiveCharacterLayer").then((m) => m.LiveCharacterCanvas), { ssr: false });

const EXPRESSION_ICON: Record<string, string> = { neutral: "🙂", happy: "😄", curious: "🤔", thinking: "💭", surprised: "😮", concerned: "😟" };
const EXPRESSIONS = ["neutral", "happy", "curious", "thinking", "surprised", "concerned"];
const GESTURES = ["wave", "nod", "point", "shrug", "bow"];
const POLL_MS = 1500;
const HEARTBEAT_MS = 15000;

export default function LiveCharacterRoom({ sessionId }: { sessionId: string }) {
  const [detail, setDetail] = useState<LiveCharacterDetail | null>(null);
  const [session, setSession] = useState<LiveCharacterSession | null>(null);
  const [events, setEvents] = useState<LiveCharacterEvent[]>([]);
  const [myId, setMyId] = useState("");
  const [error, setError] = useState("");
  const [sceneError, setSceneError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [caps, setCaps] = useState<LiveCharacterCapabilities | null>(null);
  const [gestureNonce, setGestureNonce] = useState(0);
  const [chat, setChat] = useState("");
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [connection, setConnection] = useState<"online" | "reconnecting">("online");
  const cursor = useRef(0);
  const pendingChatId = useRef<string | null>(null);
  const lastGestureSeq = useRef(0);

  const loadDetail = useCallback(async () => {
    const result = await liveCharacterRequest<LiveCharacterDetail>(`/sessions/${encodeURIComponent(sessionId)}`);
    setDetail(result); setSession(result.session);
    return result;
  }, [sessionId]);

  // Initial load + join (presence) + full event history.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
        if (active) setMyId(data.session?.user.id || "");
        const first = await loadDetail();
        if (!first.me.joined && !["ended", "failed"].includes(first.session.status)) {
          await liveCharacterRequest(`/sessions/${encodeURIComponent(sessionId)}/join`, { method: "POST" });
          await loadDetail();
        }
        const history = await liveCharacterRequest<{ items: LiveCharacterEvent[] }>(`/sessions/${encodeURIComponent(sessionId)}/events?after_seq=0&limit=500`);
        if (!active) return;
        setEvents(history.items);
        cursor.current = history.items.length ? history.items[history.items.length - 1].seq : 0;
        lastGestureSeq.current = cursor.current;
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Sesi tidak dapat dibuka.");
      }
    })();
    return () => { active = false; };
  }, [sessionId, loadDetail]);

  // Event sync loop (API-mediated pull; resumes from last seq after reconnect).
  useEffect(() => {
    if (!detail) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const result = await liveCharacterRequest<{ items: LiveCharacterEvent[]; session: LiveCharacterSession }>(
          `/sessions/${encodeURIComponent(sessionId)}/events?after_seq=${cursor.current}`);
        if (stopped) return;
        setConnection("online");
        setSession(result.session);
        if (result.items.length) {
          cursor.current = result.items[result.items.length - 1].seq;
          setEvents((prev) => {
            const seen = new Set(prev.map((e) => e.seq));
            return [...prev, ...result.items.filter((e) => !seen.has(e.seq))].slice(-500);
          });
          const gestureEvent = [...result.items].reverse().find((e) => (e.event_type === "character.reply" || e.event_type === "character.intent") && e.seq > lastGestureSeq.current);
          if (gestureEvent) { lastGestureSeq.current = gestureEvent.seq; setGestureNonce((n) => n + 1); }
          if (result.items.some((e) => e.event_type.startsWith("presence."))) void loadDetail().catch(() => undefined);
        }
      } catch {
        if (!stopped) setConnection("reconnecting");
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [detail, sessionId, loadDetail]);

  // Presence heartbeat + leave on exit.
  useEffect(() => {
    if (!detail?.me.joined) return;
    const beat = async () => {
      try {
        const result = await liveCharacterRequest<{ participants: LiveCharacterDetail["participants"] }>(
          `/sessions/${encodeURIComponent(sessionId)}/heartbeat`, { method: "POST", body: JSON.stringify({}) });
        setDetail((d) => d ? { ...d, participants: result.participants } : d);
      } catch { /* the event loop reports connectivity */ }
    };
    const timer = setInterval(beat, HEARTBEAT_MS);
    return () => { clearInterval(timer); void liveCharacterRequest(`/sessions/${encodeURIComponent(sessionId)}/leave`, { method: "POST", keepalive: true }).catch(() => undefined); };
  }, [detail?.me.joined, sessionId]);

  const isHost = Boolean(session?.is_host);
  const live = session?.status === "live";
  const closed = session ? ["ended", "failed"].includes(session.status) : false;
  const lastReply = useMemo(() => [...events].reverse().find((e) => e.event_type === "character.reply"), [events]);
  const chatLog = useMemo(() => events.filter((e) => ["chat.message", "character.reply", "character.reply_failed", "session.status", "presence.join", "presence.leave"].includes(e.event_type)), [events]);
  const names = useMemo(() => Object.fromEntries((detail?.participants || []).map((p) => [p.user_id, p.display_name])), [detail?.participants]);

  async function transition(next: "live" | "paused" | "ended") {
    if (!session) return;
    setBusy(true); setNotice("");
    try {
      const result = await liveCharacterRequest<{ session: LiveCharacterSession }>(`/sessions/${encodeURIComponent(sessionId)}/transition`, {
        method: "POST", body: JSON.stringify({ next_status: next, expected_state_version: session.state_version }) });
      setSession(result.session);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Status sesi gagal diubah.");
      void loadDetail().catch(() => undefined);
    } finally { setBusy(false); }
  }

  async function intent(body: Record<string, string>) {
    setBusy(true); setNotice("");
    try {
      const result = await liveCharacterRequest<{ session: LiveCharacterSession }>(`/sessions/${encodeURIComponent(sessionId)}/character/intent`, {
        method: "POST", body: JSON.stringify({ ...body, client_event_id: newClientEventId("intent") }) });
      setSession(result.session);
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Aksi karakter gagal."); }
    finally { setBusy(false); }
  }

  const move = useCallback(async (x: number, z: number) => {
    setNotice("");
    try {
      const result = await liveCharacterRequest<{ session: LiveCharacterSession }>(`/sessions/${encodeURIComponent(sessionId)}/character/move`, {
        method: "POST", body: JSON.stringify({ target: [Number(x.toFixed(2)), Number(z.toFixed(2))], client_event_id: newClientEventId("move") }) });
      setSession(result.session);
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Karakter tidak dapat bergerak ke titik itu."); }
  }, [sessionId]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = chat.trim();
    if (!body) return;
    setSending(true); setNotice("");
    pendingChatId.current = pendingChatId.current || newClientEventId("chat");
    try {
      const result = await liveCharacterRequest<{ character_reply?: { status: string; error_code?: string } }>(`/sessions/${encodeURIComponent(sessionId)}/chat`, {
        method: "POST", body: JSON.stringify({ body, client_event_id: pendingChatId.current }) });
      pendingChatId.current = null;
      setChat("");
      const status = result.character_reply?.status;
      if (status === "character_not_live") setNotice("Pesan terkirim. Karakter akan membalas setelah host memulai sesi (Live).");
      else if (status === "unavailable") setNotice(result.character_reply?.error_code === "PUBLIC_AGENT_CONSUMER_GRANT_REQUIRED" ? "Pemilik Agent belum memberi akses untuk Anda mengobrol dengan karakter ini." : "Karakter belum dapat membalas: Agent, Skill terbit, atau Model Router belum siap.");
      else if (status === "failed" || status === "pending_reconciliation") setNotice("Balasan karakter belum terkonfirmasi. Coba kirim pesan baru.");
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Pesan gagal dikirim."); }
    finally { setSending(false); }
  }

  if (error) return <main className="mx-auto max-w-3xl p-6"><p role="alert" className="rounded-xl border border-rose-700 bg-rose-50 p-3 text-sm text-rose-800">{error}</p><Link href="/live-character" className="mt-3 inline-block text-sm font-bold underline">Kembali</Link></main>;
  if (!detail || !session) return <main className="mx-auto max-w-3xl p-6"><p role="status" className="text-sm text-slate-600">Membuka ruang karakter…</p></main>;

  const asset = detail.asset;
  const state = session.character_state || {};
  const markers = detail.participants.map((p) => ({ user_id: p.user_id, display_name: p.display_name, avatar_position: p.avatar_position, online: p.online, is_me: p.user_id === myId }));

  return (
    <main className="mx-auto w-full max-w-6xl space-y-3 px-4 py-5 text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border-2 border-slate-900 bg-white p-4 shadow-[3px_3px_0px_#0f172a]">
        <div>
          <Link href="/live-character" className="text-xs font-bold text-sky-800 underline">← Live AI Character</Link>
          <h1 className="mt-1 text-xl font-black">{session.title}</h1>
          <p className="text-xs text-slate-600">{detail.agent?.display_name || "AI Agent"} · {session.visibility === "public" ? "Publik" : "Privat"} · {detail.participants.filter((p) => p.online).length} hadir</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-md border-2 border-slate-900 px-2 py-1 text-xs font-black uppercase ${live ? "bg-rose-300" : "bg-slate-100"}`}>{live ? "● Live" : session.status}</span>
          {connection === "reconnecting" && <span role="status" className="rounded-md border border-amber-700 bg-amber-50 px-2 py-1 text-xs text-amber-900">Menyambung ulang…</span>}
          {isHost && !closed && <>
            {session.status !== "live" && <button type="button" disabled={busy} onClick={() => void transition("live")} className="rounded-lg border-2 border-slate-900 bg-emerald-200 px-3 py-1.5 text-xs font-black disabled:opacity-40">{session.status === "paused" ? "Lanjutkan" : "Mulai Live"}</button>}
            {session.status === "live" && <button type="button" disabled={busy} onClick={() => void transition("paused")} className="rounded-lg border-2 border-slate-900 bg-amber-100 px-3 py-1.5 text-xs font-black disabled:opacity-40">Jeda</button>}
            <button type="button" disabled={busy} onClick={() => void transition("ended")} className="rounded-lg border-2 border-slate-900 bg-rose-100 px-3 py-1.5 text-xs font-black disabled:opacity-40">Akhiri</button>
          </>}
        </div>
      </header>

      <p className="rounded-xl border border-violet-700 bg-violet-50 p-2 text-xs text-violet-950">🤖 {detail.ai_disclosure}{detail.agent?.disclosure ? ` ${detail.agent.disclosure}` : ""}</p>
      {asset?.disclosure && <p className="rounded-xl border border-amber-700 bg-amber-50 p-2 text-xs text-amber-950">{asset.disclosure}</p>}
      {notice && <p role="status" className="rounded-xl border border-sky-700 bg-sky-50 p-2 text-xs text-sky-900">{notice}</p>}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-label="Ruang spasial karakter" className="relative overflow-hidden rounded-2xl border-2 border-slate-900 bg-slate-100" style={{ minHeight: 420 }}>
          {asset?.asset_url && !sceneError ? <div style={{ height: 460 }}>
            <LiveCharacterCanvas assetUrl={asset.asset_url} state={state} gestureNonce={gestureNonce}
              boundsHalfExtent={Number(session.bounds_half_extent_m) || 8} markers={markers}
              canMove={isHost && live} onFloorClick={(x, z) => void move(x, z)}
              onLoaded={() => setLoaded(true)} onCapabilities={setCaps}
              onError={(cause) => setSceneError(cause.message || "Renderer gagal memuat karakter.")} />
          </div> : <div role="alert" className="p-4 text-sm">
            <p className="font-bold">Karakter 3D tidak dapat ditampilkan.</p>
            <p className="text-slate-600">{sceneError || (detail.asset_status === "asset_withdrawn" ? "Aset karakter sudah ditarik dari katalog." : "URL aset belum dapat diterbitkan oleh server (" + (asset?.asset_error || "unknown") + ").")}</p>
            <button type="button" onClick={() => { setSceneError(""); setLoaded(false); void loadDetail().catch(() => undefined); }} className="mt-2 rounded-lg border-2 border-slate-900 bg-white px-3 py-1 text-xs font-black">Coba lagi</button>
            <p className="mt-2 text-xs text-slate-500">Mode teks tetap aktif: Anda masih dapat mengobrol dengan karakter di panel chat.</p>
          </div>}
          {asset?.asset_url && !sceneError && !loaded && <p role="status" className="absolute left-3 top-3 rounded-md bg-white/90 px-2 py-1 text-xs">Memuat karakter 3D…</p>}
          {lastReply && <div className="pointer-events-none absolute left-1/2 top-4 max-w-[80%] -translate-x-1/2 rounded-2xl border-2 border-slate-900 bg-white px-3 py-2 text-sm shadow-[2px_2px_0px_#0f172a]">
            <span className="mr-1" aria-label={`Ekspresi ${String(state.expression || "neutral")}`}>{EXPRESSION_ICON[String(state.expression || "neutral")] || "🙂"}</span>
            {String(lastReply.payload.speak || "")}
          </div>}
          {isHost && live && <p className="absolute bottom-2 left-3 rounded-md bg-white/90 px-2 py-1 text-[11px]">Klik lantai untuk memindahkan karakter.</p>}
          {caps && <p className="absolute bottom-2 right-3 max-w-[60%] rounded-md bg-white/90 px-2 py-1 text-right text-[11px] text-slate-600">
            {caps.clips.length ? `Animasi aset: ${caps.clips.slice(0, 4).join(", ")}${caps.clips.length > 4 ? "…" : ""}` : "Aset tanpa klip animasi"}
            {caps.fallback ? " · gerak fallback prosedural" : ""} · lip-sync tidak tersedia
          </p>}
        </section>

        <section aria-label="Chat ruang karakter" className="flex flex-col rounded-2xl border-2 border-slate-900 bg-white" style={{ minHeight: 420 }}>
          <div className="flex-1 space-y-2 overflow-y-auto p-3" style={{ maxHeight: 380 }}>
            {chatLog.map((e) => {
              if (e.event_type === "chat.message") return <p key={e.seq} className={`rounded-xl px-3 py-2 text-sm ${e.actor_user_id === myId ? "ml-8 bg-sky-100" : "mr-8 bg-slate-100"}`}><span className="block text-[10px] font-bold text-slate-500">{e.actor_user_id === myId ? "Anda" : names[e.actor_user_id || ""] || "Peserta"}</span>{String(e.payload.body || "")}</p>;
              if (e.event_type === "character.reply") return <p key={e.seq} className="mr-8 rounded-xl border border-violet-300 bg-violet-50 px-3 py-2 text-sm"><span className="block text-[10px] font-bold text-violet-700">🤖 {detail.agent?.display_name || "AI Character"}</span>{String(e.payload.speak || "")}</p>;
              if (e.event_type === "character.reply_failed") return <p key={e.seq} className="text-center text-[11px] text-amber-800">Karakter belum dapat membalas ({String(e.payload.error_code || "error")}).</p>;
              if (e.event_type === "session.status") return <p key={e.seq} className="text-center text-[11px] text-slate-500">Status sesi: {String(e.payload.status || "")}</p>;
              return <p key={e.seq} className="text-center text-[11px] text-slate-400">{names[e.actor_user_id || ""] || "Peserta"} {e.event_type === "presence.join" ? "bergabung" : "keluar"}</p>;
            })}
            {!chatLog.length && <p className="text-xs text-slate-500">Belum ada percakapan. Sapa karakternya!</p>}
          </div>
          <form onSubmit={send} className="flex gap-2 border-t-2 border-slate-900 p-2">
            <input value={chat} onChange={(e) => setChat(e.target.value)} disabled={closed || !detail.me.joined && !isHost} maxLength={1000} placeholder={closed ? "Sesi telah berakhir" : "Tulis pesan ke karakter…"} className="flex-1 rounded-lg border border-slate-400 p-2 text-sm" aria-label="Pesan" />
            <button disabled={sending || closed || !chat.trim()} className="rounded-lg border-2 border-slate-900 bg-sky-200 px-3 text-sm font-black disabled:opacity-40">{sending ? "…" : "Kirim"}</button>
          </form>
        </section>
      </div>

      {isHost && live && <section aria-label="Kontrol karakter" className="flex flex-wrap items-center gap-2 rounded-2xl border-2 border-slate-900 bg-slate-50 p-3">
        <span className="text-xs font-black">Ekspresi:</span>
        {EXPRESSIONS.map((x) => <button key={x} type="button" disabled={busy} onClick={() => void intent({ expression: x })} aria-pressed={state.expression === x} className={`rounded-lg border px-2 py-1 text-xs ${state.expression === x ? "border-slate-900 bg-sky-100 font-bold" : "border-slate-400 bg-white"}`}>{EXPRESSION_ICON[x]} {x}</button>)}
        <span className="ml-2 text-xs font-black">Gestur:</span>
        {GESTURES.map((g) => <button key={g} type="button" disabled={busy} onClick={() => void intent({ gesture: g })} className="rounded-lg border border-slate-400 bg-white px-2 py-1 text-xs">{g}</button>)}
      </section>}
    </main>
  );
}
