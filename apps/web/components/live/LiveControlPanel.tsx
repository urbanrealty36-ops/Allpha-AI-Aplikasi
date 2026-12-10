"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  ACTIVE_STATUSES, LIVE_TEMPLATES, LiveInvitation, LiveProfile, LiveRole, LiveSession, LiveTemplate, ROLE_LABEL,
  STATUS_LABEL, displayName, liveRequest, newKey, post,
} from "@/lib/live-stage-api";
import type { LiveStageController } from "@/lib/use-live-stage";
import type { LiveMediaController } from "@/lib/use-live-media";

type Props = {
  controller: LiveStageController;
  media: LiveMediaController;
  selectedId: string | null;
  onSelect: (sessionId: string | null) => void;
  onGoLive: () => Promise<void>;
};

const btn = "rounded-lg border-2 border-slate-900 px-3 py-2 text-xs font-black disabled:opacity-40";
const MODERATOR_ROLES: LiveRole[] = ["host", "cohost", "moderator"];

export default function LiveControlPanel({ controller, media, selectedId, onSelect, onGoLive }: Props) {
  const { state } = controller;
  const [mine, setMine] = useState<LiveSession[]>([]);
  const [discover, setDiscover] = useState<LiveSession[]>([]);
  const [invitations, setInvitations] = useState<LiveInvitation[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState<LiveTemplate>("presentation");
  const [visibility, setVisibility] = useState<"public" | "followers" | "private">("public");
  const [scheduledAt, setScheduledAt] = useState("");
  const [peopleQuery, setPeopleQuery] = useState("");
  const [people, setPeople] = useState<NonNullable<LiveProfile>[]>([]);
  const [inviteRole, setInviteRole] = useState<LiveRole>("speaker");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const createKey = useRef<string | null>(null);

  const loadLists = useCallback(async () => {
    try {
      const [own, live, invites] = await Promise.all([
        liveRequest<{ items: LiveSession[] }>("/v1/live/sessions"),
        liveRequest<{ items: LiveSession[] }>("/v1/live/discover"),
        liveRequest<{ items: LiveInvitation[] }>("/v1/live/invitations"),
      ]);
      setMine(own.items || []); setDiscover(live.items || []); setInvitations(invites.items || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Daftar Live tidak dapat dimuat.");
    }
  }, []);

  useEffect(() => { void loadLists(); const id = setInterval(loadLists, 20000); return () => clearInterval(id); }, [loadLists]);

  async function run(label: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); if (done) setNotice(done); await loadLists(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : `${label} gagal.`); }
    finally { setBusy(false); }
  }

  async function createSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) return;
    createKey.current = createKey.current || newKey();
    await run("Membuat sesi", async () => {
      const result = await post<{ session: LiveSession }>("/v1/live/sessions", {
        title: title.trim(), description, template, visibility,
        ...(scheduledAt ? { scheduled_at: new Date(scheduledAt).toISOString() } : {}),
        idempotency_key: createKey.current,
      });
      createKey.current = null;
      setTitle(""); setDescription(""); setScheduledAt("");
      if (result.session?.id) onSelect(result.session.id);
    }, "Sesi Live dibuat. Siapkan lobby, undang peserta, lalu mulai siaran.");
  }

  async function searchPeople(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (peopleQuery.trim().length < 2) return;
    await run("Mencari pengguna", async () => {
      const result = await liveRequest<{ items: NonNullable<LiveProfile>[] }>(`/v1/live/people?q=${encodeURIComponent(peopleQuery.trim())}`);
      setPeople(result.items || []);
      if (!result.items?.length) setNotice("Tidak ada pengguna publik yang cocok.");
    });
  }

  async function respondInvite(invite: LiveInvitation, accept: boolean) {
    await run("Menjawab undangan", async () => {
      await post(`/v1/live/sessions/${encodeURIComponent(invite.session_id)}/invitation`, { accept, idempotency_key: `invite-${invite.id}-${accept}` });
      if (accept) onSelect(invite.session_id);
    }, accept ? "Undangan diterima. Anda bergabung ke sesi." : "Undangan ditolak.");
  }

  const session = state.session;
  const role = state.role;
  const isHost = role === "host";
  const canModerate = role !== null && MODERATOR_ROLES.includes(role);
  const canManageRoles = role === "host" || role === "cohost";
  const status = session?.status;
  const active = status ? ACTIVE_STATUSES.includes(status) : false;
  const raisedHands = state.participants.filter(p => p.hand_raised && p.status === "joined");
  const questions = state.events.filter(e => e.event_type === "stage_qa_submitted").slice(-8).reverse();
  const nameOf = (userId: string | null) => {
    const participant = state.participants.find(p => p.user_id === userId);
    return displayName(participant?.profile, userId);
  };

  return (
    <section className="mx-auto my-6 w-full max-w-5xl space-y-4 px-4 text-slate-900">
      <div className="rounded-3xl border-2 border-slate-900 bg-white p-4 shadow-[3px_3px_0px_#0f172a] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-black uppercase tracking-[.18em] text-sky-800">Live Stage Collaboration</p>
            <h2 className="mt-1 text-xl font-black">Sesi, Peserta & Moderasi</h2>
            <p className="mt-1 text-xs text-slate-600">Host, co-host, speaker, tamu, penonton, dan moderator dikelola oleh FastAPI. Audio/video lewat LiveKit.</p>
          </div>
          <button type="button" onClick={() => { void loadLists(); controller.refresh(); }} disabled={busy} className={`${btn} bg-slate-100`}>Muat ulang</button>
        </div>
        {error && <p role="alert" className="mt-3 rounded-xl border border-rose-700 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        {notice && <p role="status" className="mt-3 rounded-xl border border-emerald-700 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}

        {invitations.length > 0 && (
          <div className="mt-4 space-y-2 rounded-2xl border-2 border-violet-700 bg-violet-50 p-3">
            <h3 className="text-sm font-black">Undangan untuk Anda</h3>
            {invitations.map(invite => (
              <div key={invite.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white p-2 text-xs">
                <span><strong>{invite.session.title}</strong> · sebagai {ROLE_LABEL[invite.participant_role]} · dari {displayName(invite.invited_by_profile)}</span>
                <span className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void respondInvite(invite, true)} className={`${btn} bg-emerald-200`}>Terima</button>
                  <button type="button" disabled={busy} onClick={() => void respondInvite(invite, false)} className={`${btn} bg-white`}>Tolak</button>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
          <div className="space-y-4">
            <form onSubmit={createSession} className="space-y-2 rounded-2xl border border-slate-300 bg-slate-50 p-3">
              <h3 className="text-sm font-black">Buat sesi baru</h3>
              <input value={title} onChange={e => setTitle(e.target.value)} required maxLength={160} placeholder="Judul sesi" className="w-full rounded-lg border border-slate-400 bg-white p-2 text-sm" />
              <textarea value={description} onChange={e => setDescription(e.target.value)} maxLength={4000} rows={2} placeholder="Deskripsi (opsional)" className="w-full rounded-lg border border-slate-400 bg-white p-2 text-sm" />
              <div className="grid grid-cols-2 gap-2">
                <select value={template} onChange={e => setTemplate(e.target.value as LiveTemplate)} aria-label="Template" className="rounded-lg border border-slate-400 bg-white p-2 text-xs">
                  {LIVE_TEMPLATES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <select value={visibility} onChange={e => setVisibility(e.target.value as typeof visibility)} aria-label="Visibilitas" className="rounded-lg border border-slate-400 bg-white p-2 text-xs">
                  <option value="public">Publik</option><option value="followers">Pengikut</option><option value="private">Privat (undangan)</option>
                </select>
              </div>
              <label className="block text-[11px] font-bold text-slate-600">Jadwal (opsional)
                <input type="datetime-local" value={scheduledAt} onChange={e => setScheduledAt(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-400 bg-white p-2 text-xs" />
              </label>
              <button disabled={busy || !title.trim()} className={`${btn} w-full bg-sky-200`}>Buat sesi Live</button>
            </form>

            <div className="space-y-2">
              <h3 className="text-sm font-black">Live sekarang & akan datang</h3>
              {discover.map(item => (
                <button key={item.id} type="button" onClick={() => onSelect(item.id)} className={`w-full rounded-xl border-2 p-3 text-left ${selectedId === item.id ? "border-slate-900 bg-sky-50" : "border-slate-300 bg-white"}`}>
                  <span className="block text-sm font-bold">{item.title}</span>
                  <span className="mt-1 block text-xs text-slate-600">{STATUS_LABEL[item.status]} · {displayName(item.host)} · {item.online_count ?? 0} online</span>
                </button>
              ))}
              {!discover.length && <p className="rounded-xl border border-dashed border-slate-400 p-3 text-xs text-slate-500">Belum ada sesi publik yang aktif.</p>}
              <h3 className="pt-2 text-sm font-black">Sesi Anda</h3>
              {mine.map(item => (
                <button key={item.id} type="button" onClick={() => onSelect(item.id)} className={`w-full rounded-xl border-2 p-3 text-left ${selectedId === item.id ? "border-slate-900 bg-sky-50" : "border-slate-300 bg-white"}`}>
                  <span className="block text-sm font-bold">{item.title}</span>
                  <span className="mt-1 block text-xs text-slate-600">{STATUS_LABEL[item.status]} · {item.is_host ? "Host" : "Peserta"}</span>
                </button>
              ))}
              {!mine.length && <p className="rounded-xl border border-dashed border-slate-400 p-3 text-xs text-slate-500">Belum ada sesi Live pada akun ini.</p>}
            </div>
          </div>

          <div className="rounded-2xl border-2 border-slate-900 bg-slate-50 p-3">
            {!selectedId && <p className="text-xs text-slate-500">Pilih atau buat sesi untuk mulai berkolaborasi.</p>}
            {selectedId && !session && state.connection !== "not_member" && <p className="text-xs text-slate-500">Memuat sesi…</p>}
            {selectedId && state.connection === "not_member" && (
              <div className="space-y-2">
                <p className="text-sm font-bold">Anda belum bergabung ke sesi ini.</p>
                <button type="button" disabled={busy} onClick={() => void run("Bergabung", controller.join, "Anda bergabung sebagai penonton.")} className={`${btn} bg-emerald-200`}>Gabung sesi</button>
              </div>
            )}
            {state.connection === "removed" && <p role="alert" className="rounded-xl border border-rose-700 bg-rose-50 p-3 text-sm text-rose-800">{state.error}</p>}
            {session && state.connection !== "removed" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-black">{session.title}</h3>
                    <p className="text-xs text-slate-600">{STATUS_LABEL[session.status]} · {LIVE_TEMPLATES.find(t => t.value === session.template)?.label} · Anda: {role ? ROLE_LABEL[role] : "—"} · {state.onlineCount} online</p>
                    {session.moderation_reason && <p className="text-xs text-rose-700">Alasan moderasi: {session.moderation_reason}</p>}
                  </div>
                  <span className={`rounded-lg border border-slate-900 px-2 py-1 text-[10px] font-black uppercase ${state.connection === "connected" ? "bg-emerald-100" : "bg-amber-100"}`}>
                    {state.connection === "connected" ? "Tersinkron" : state.connection === "reconnecting" ? "Menyambung ulang…" : "Menghubungkan…"}
                  </span>
                </div>
                {state.connection === "reconnecting" && <p className="rounded-lg border border-amber-700 bg-amber-50 p-2 text-xs text-amber-900">{state.error} Aksi tetap aman diulang; data akan disinkronkan saat koneksi pulih.</p>}

                {/* Lifecycle */}
                {(isHost || role === "cohost" || role === "moderator") && (
                  <div className="flex flex-wrap gap-2">
                    {isHost && status === "planned" && <button type="button" disabled={busy} onClick={() => void run("Membuka lobby", () => controller.transition("preparing", "host_opened_lobby"), "Lobby dibuka. Peserta bisa bergabung dan chat.")} className={`${btn} bg-emerald-100`}>Buka lobby</button>}
                    {isHost && ["planned", "preparing", "paused", "reconnecting"].includes(status || "") && <button type="button" disabled={busy} onClick={() => void run("Mulai siaran", onGoLive, "Siaran dimulai.")} className={`${btn} bg-rose-200`}>Mulai siaran</button>}
                    {(isHost || role === "cohost") && status === "live" && <button type="button" disabled={busy} onClick={() => void run("Jeda", () => controller.transition("paused", "host_paused"))} className={`${btn} bg-amber-100`}>Jeda</button>}
                    {isHost && ["live", "paused", "reconnecting"].includes(status || "") && <button type="button" disabled={busy} onClick={() => void run("Mengakhiri", () => controller.transition("ended", "host_ended"), "Sesi diakhiri.")} className={`${btn} bg-white`}>Akhiri sesi</button>}
                    {isHost && ["planned", "preparing"].includes(status || "") && <button type="button" disabled={busy} onClick={() => void run("Membatalkan", () => controller.transition("cancelled", "host_cancelled"), "Sesi dibatalkan.")} className={`${btn} bg-white`}>Batalkan</button>}
                    {active && <button type="button" disabled={busy} onClick={() => { if (window.confirm("Hentikan sesi ini karena pelanggaran? Semua peserta akan diputus.")) void run("Penghentian darurat", () => controller.transition("moderation_stopped", "emergency_stop"), "Sesi dihentikan."); }} className={`${btn} bg-rose-600 text-white`}>Hentikan darurat</button>}
                  </div>
                )}
                {!isHost && role && (
                  <button type="button" disabled={busy} onClick={() => void run("Keluar", controller.leave, "Anda keluar dari sesi.")} className={`${btn} bg-white`}>Keluar sesi</button>
                )}

                {/* Media */}
                <div className="rounded-xl border border-slate-300 bg-white p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>Audio/Video (LiveKit)</strong>
                    <span className="font-mono">{state.mediaPlane?.status === "not_configured" ? "Belum dikonfigurasi di server" : media.connection}</span>
                  </div>
                  {media.error && <p className="mt-1 text-rose-700">{media.error}</p>}
                  {media.connection === "connected" && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {media.canPublish ? <>
                        <button type="button" onClick={() => void media.toggleMic()} className={`${btn} ${media.micEnabled ? "bg-emerald-100" : "bg-white"}`}>{media.micEnabled ? "Matikan mic" : "Nyalakan mic"}</button>
                        <button type="button" onClick={() => void media.toggleCamera()} className={`${btn} ${media.cameraEnabled ? "bg-emerald-100" : "bg-white"}`}>{media.cameraEnabled ? "Matikan kamera" : "Nyalakan kamera"}</button>
                        <button type="button" onClick={() => void media.toggleScreen()} className={`${btn} ${media.screenEnabled ? "bg-emerald-100" : "bg-white"}`}>{media.screenEnabled ? "Stop berbagi layar" : "Bagikan layar"}</button>
                      </> : <span className="text-slate-600">Anda menonton. Angkat tangan untuk minta bicara.</span>}
                    </div>
                  )}
                  {(media.connection === "failed" || media.connection === "unavailable") && active && <button type="button" onClick={media.reconnect} className={`${btn} mt-2 bg-white`}>Sambungkan ulang media</button>}
                </div>

                {/* Audience interaction */}
                {role && active && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy} onClick={() => void run("Angkat tangan", () => controller.raiseHand(!state.me?.hand_raised))} className={`${btn} bg-amber-100`}>{state.me?.hand_raised ? "Turunkan tangan" : "Angkat tangan"}</button>
                      {(["like", "clap", "heart", "laugh", "wow"] as const).map(reaction => (
                        <button key={reaction} type="button" disabled={busy || (!session.reactions_enabled && !canModerate)} onClick={() => void run("Reaksi", () => controller.react(reaction))} className="rounded-lg border border-slate-900 bg-white px-3 py-2 text-xs font-bold disabled:opacity-40">
                          {({ like: "👍", clap: "👏", heart: "❤️", laugh: "😂", wow: "😮" } as const)[reaction]} {state.reactions[reaction] ?? 0}
                        </button>
                      ))}
                    </div>
                    <form onSubmit={e => { e.preventDefault(); if (question.trim()) void run("Pertanyaan", async () => { await controller.askQuestion(question.trim()); setQuestion(""); }, "Pertanyaan terkirim."); }} className="flex gap-2">
                      <input value={question} onChange={e => setQuestion(e.target.value)} maxLength={500} placeholder="Ajukan pertanyaan (Q&A)" className="flex-1 rounded-lg border border-slate-400 bg-white p-2 text-xs" />
                      <button disabled={busy || !question.trim()} className={`${btn} bg-sky-100`}>Kirim</button>
                    </form>
                  </div>
                )}

                {/* Speaker queue & Q&A */}
                {(raisedHands.length > 0 || questions.length > 0) && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-300 bg-white p-2 text-xs">
                      <h4 className="font-black">Antrean bicara</h4>
                      {raisedHands.map(p => (
                        <div key={p.id} className="mt-1 flex items-center justify-between gap-2">
                          <span>✋ {displayName(p.profile, p.user_id)}</span>
                          {canManageRoles && p.participant_role !== "speaker" && <button type="button" disabled={busy} onClick={() => void run("Undang bicara", () => controller.changeRole(p.user_id, "speaker"), "Peserta dijadikan speaker.")} className="rounded-md border border-slate-900 px-2 py-0.5 font-bold">Undang bicara</button>}
                        </div>
                      ))}
                      {!raisedHands.length && <p className="text-slate-500">Tidak ada.</p>}
                    </div>
                    <div className="rounded-xl border border-slate-300 bg-white p-2 text-xs">
                      <h4 className="font-black">Pertanyaan</h4>
                      {questions.map(q => <p key={q.id} className="mt-1"><strong>{nameOf(q.actor_user_id)}:</strong> {String(q.payload.text || "")}</p>)}
                      {!questions.length && <p className="text-slate-500">Belum ada.</p>}
                    </div>
                  </div>
                )}

                {/* Settings */}
                {canModerate && session.status !== "ended" && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-300 bg-white p-2 text-xs">
                    <label className="flex items-center gap-1 font-bold"><input type="checkbox" checked={session.chat_enabled} disabled={busy} onChange={e => void run("Pengaturan", () => controller.updateSettings({ chat_enabled: e.target.checked }))} /> Chat aktif</label>
                    <label className="flex items-center gap-1 font-bold"><input type="checkbox" checked={session.reactions_enabled} disabled={busy} onChange={e => void run("Pengaturan", () => controller.updateSettings({ reactions_enabled: e.target.checked }))} /> Reaksi aktif</label>
                    <label className="flex items-center gap-1 font-bold">Slow mode
                      <select value={session.chat_slow_mode_seconds} disabled={busy} onChange={e => void run("Pengaturan", () => controller.updateSettings({ chat_slow_mode_seconds: Number(e.target.value) }))} className="rounded border border-slate-400 p-1">
                        {[0, 5, 10, 30, 60, 120].map(v => <option key={v} value={v}>{v ? `${v} dtk` : "Mati"}</option>)}
                      </select>
                    </label>
                  </div>
                )}

                {/* Invite */}
                {canManageRoles && active || (canManageRoles && status === "planned") ? (
                  <div className="space-y-2 border-t border-slate-300 pt-3">
                    <h4 className="text-xs font-black">Undang peserta</h4>
                    <form onSubmit={searchPeople} className="flex gap-2">
                      <input value={peopleQuery} onChange={e => setPeopleQuery(e.target.value)} placeholder="Cari username atau nama" className="flex-1 rounded-lg border border-slate-400 bg-white p-2 text-xs" />
                      <select value={inviteRole} onChange={e => setInviteRole(e.target.value as LiveRole)} aria-label="Peran undangan" className="rounded-lg border border-slate-400 bg-white p-2 text-xs">
                        {(isHost ? ["cohost", "speaker", "guest", "viewer", "moderator"] : ["speaker", "guest", "viewer"]).map(r => <option key={r} value={r}>{ROLE_LABEL[r as LiveRole]}</option>)}
                      </select>
                      <button disabled={busy || peopleQuery.trim().length < 2} className={`${btn} bg-violet-100`}>Cari</button>
                    </form>
                    {people.map(person => (
                      <div key={person.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white p-2 text-xs">
                        <span>{displayName(person)}{person.username ? ` · @${person.username}` : ""}</span>
                        <button type="button" disabled={busy} onClick={() => void run("Mengundang", () => controller.invite(person.id, inviteRole), `Undangan terkirim sebagai ${ROLE_LABEL[inviteRole]}.`)} className="rounded-md border border-slate-900 px-2 py-1 font-bold">Undang</button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Participants */}
                <div className="space-y-2 border-t border-slate-300 pt-3">
                  <h4 className="text-xs font-black">Peserta ({state.participants.length})</h4>
                  {state.participants.map(p => {
                    const target = p.participant_role;
                    const canAct = canModerate && target !== "host" && (isHost || !["cohost", "moderator"].includes(target)) && p.status === "joined";
                    const muted = p.chat_muted_until && new Date(p.chat_muted_until) > new Date();
                    return (
                      <div key={p.id} className="rounded-lg border border-slate-300 bg-white p-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0">
                            <span className={`mr-1 inline-block h-2 w-2 rounded-full ${p.online ? "bg-emerald-500" : "bg-slate-300"}`} aria-label={p.online ? "online" : "offline"} />
                            <strong>{displayName(p.profile, p.user_id)}</strong> · {ROLE_LABEL[target]}{p.status === "invited" ? " (diundang)" : ""}{p.hand_raised ? " ✋" : ""}{muted ? " · dibisukan" : ""}{p.media_publish_revoked ? " · mic/kamera dicabut" : ""}
                          </span>
                          {canManageRoles && target !== "host" && (isHost || !["cohost", "moderator"].includes(target)) && (
                            <select value={target} disabled={busy} onChange={e => void run("Mengubah peran", () => controller.changeRole(p.user_id, e.target.value as LiveRole), "Peran diperbarui.")} aria-label="Ubah peran" className="rounded border border-slate-400 p-1">
                              {(isHost ? ["cohost", "speaker", "guest", "viewer", "moderator"] : ["speaker", "guest", "viewer"]).map(r => <option key={r} value={r}>{ROLE_LABEL[r as LiveRole]}</option>)}
                            </select>
                          )}
                        </div>
                        {canAct && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            <button type="button" disabled={busy} onClick={() => void run("Moderasi", () => controller.moderate(p.user_id, muted ? "unmute_chat" : "mute_chat", muted ? undefined : 600), muted ? "Chat dibuka." : "Peserta dibisukan 10 menit.")} className="rounded-md border border-slate-900 px-2 py-0.5 font-bold">{muted ? "Buka chat" : "Bisukan chat"}</button>
                            {role !== "moderator" && <button type="button" disabled={busy} onClick={() => void run("Moderasi", () => controller.moderate(p.user_id, p.media_publish_revoked ? "allow_publish" : "revoke_publish"))} className="rounded-md border border-slate-900 px-2 py-0.5 font-bold">{p.media_publish_revoked ? "Izinkan mic/kamera" : "Cabut mic/kamera"}</button>}
                            <button type="button" disabled={busy} onClick={() => void run("Moderasi", () => controller.moderate(p.user_id, "remove", undefined, "removed_by_moderator"), "Peserta dikeluarkan.")} className="rounded-md border border-slate-900 px-2 py-0.5 font-bold text-rose-800">Keluarkan</button>
                            <button type="button" disabled={busy} onClick={() => { if (window.confirm("Blokir peserta ini dari sesi?")) void run("Moderasi", () => controller.moderate(p.user_id, "ban", undefined, "banned_by_moderator"), "Peserta diblokir."); }} className="rounded-md border border-rose-800 px-2 py-0.5 font-bold text-rose-800">Blokir</button>
                          </div>
                        )}
                        {role && !canModerate && p.user_id !== state.me?.user_id && target !== "host" && (
                          <button type="button" disabled={busy} onClick={() => void run("Melapor", () => controller.report("harassment", "", p.user_id), "Laporan dikirim ke tim moderasi.")} className="mt-1 text-[11px] font-bold text-slate-500 underline">Laporkan</button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {role && (
                  <div className="flex flex-wrap gap-3 border-t border-slate-300 pt-3 text-xs">
                    <label className="flex items-center gap-1 font-bold"><input type="checkbox" checked={Boolean(state.me?.recording_consent)} disabled={busy || !active} onChange={e => void run("Persetujuan rekaman", () => controller.setRecordingConsent(e.target.checked))} /> Saya setuju sesi direkam (rekaman belum diaktifkan)</label>
                    {!canModerate && <button type="button" disabled={busy} onClick={() => void run("Melapor", () => controller.report("other", "Laporan sesi dari peserta"), "Laporan sesi dikirim.")} className="font-bold text-slate-500 underline">Laporkan sesi</button>}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
