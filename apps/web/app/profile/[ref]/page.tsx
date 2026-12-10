"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { getBrowserSupabase } from "../../../lib/supabase";

type Card = { id: string; username?: string | null; display_name?: string | null; avatar_url?: string | null; bio?: string; visibility?: string; created_at?: string | null; is_ai?: boolean };
type Relationship = { following: "active" | "requested" | null; follows_you: boolean; is_friend: boolean; blocked: boolean; muted: boolean };
type Presence = { status: "online" | "away" | "offline"; last_seen_at: string | null } | null;
type AgentCard = { id: string; handle: string; display_name: string; avatar_url?: string | null; description?: string | null; disclosure?: string | null };
type Post = { id: string; body?: string | null; content_type: string; published_at?: string | null; media?: { id: string; media_type?: string; preview_url?: string | null; signed_url?: string | null }[]; engagement?: { likes: number; comments: number; shares: number }; agent?: AgentCard | null };
type ProfilePayload = { profile: Card; is_self: boolean; relationship: Relationship | null; can_view_content: boolean; counts: { followers: number; following: number; posts: number | null }; presence: Presence; agents: AgentCard[]; posts: Post[] };
type ApiError = { detail?: { message?: string; code?: string } };

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");

function presenceLabel(presence: Presence): string | null {
  if (!presence) return null;
  if (presence.status === "online") return "Online";
  if (presence.status === "away") return "Sedang tidak aktif";
  return presence.last_seen_at ? "Terakhir aktif " + new Date(presence.last_seen_at).toLocaleString("id-ID") : "Offline";
}

export default function PublicProfilePage() {
  const params = useParams<{ ref: string }>();
  const ref = decodeURIComponent(params.ref || "");
  const router = useRouter();
  const supabase = useMemo(() => getBrowserSupabase(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [data, setData] = useState<ProfilePayload | null>(null);
  const [connections, setConnections] = useState<{ direction: "followers" | "following"; items: Card[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!supabase) { setSessionReady(true); return; }
    let active = true;
    void supabase.auth.getSession().then(({ data: result }) => { if (active) { setSession(result.session); setSessionReady(true); } });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => { if (active) setSession(next); });
    return () => { active = false; sub.subscription.unsubscribe(); };
  }, [supabase]);

  const request = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (session) headers.Authorization = "Bearer " + session.access_token;
    const response = await fetch(apiBase + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, cache: "no-store" });
    const payload = await response.json().catch(() => ({})) as T & ApiError;
    if (!response.ok) throw new Error(payload.detail?.message || "Permintaan gagal (HTTP " + response.status + ").");
    return payload;
  }, [session]);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      setData(await request<ProfilePayload>("/v1/profiles/" + encodeURIComponent(ref)));
    } catch (cause) {
      setData(null);
      setError(cause instanceof Error ? cause.message : "Profil tidak dapat dimuat.");
    } finally { setLoading(false); }
  }, [ref, request]);

  useEffect(() => { if (sessionReady) void load(); }, [sessionReady, load]);

  async function act(action: () => Promise<unknown>, success: string) {
    if (!session) { router.push("/login?next=" + encodeURIComponent("/profile/" + ref)); return; }
    setBusy(true); setError(""); setNotice("");
    try { await action(); setNotice(success); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Aksi gagal."); }
    finally { setBusy(false); }
  }

  async function openConnections(direction: "followers" | "following") {
    try {
      const result = await request<{ items: Card[] }>("/v1/profiles/" + encodeURIComponent(ref) + "/connections?direction=" + direction);
      setConnections({ direction, items: result.items || [] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Daftar koneksi tidak dapat dimuat."); }
  }

  async function startMessage(targetId: string) {
    if (!session) { router.push("/login?next=" + encodeURIComponent("/profile/" + ref)); return; }
    setBusy(true); setError("");
    try {
      const result = await request<{ conversation?: { id: string } }>("/v1/messages/conversations", { method: "POST", body: JSON.stringify({ recipient_user_id: targetId }) });
      if (result.conversation?.id) router.push("/messages?conversation_id=" + encodeURIComponent(result.conversation.id));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Percakapan tidak dapat dibuat."); }
    finally { setBusy(false); }
  }

  if (loading) return <main className="mx-auto max-w-3xl p-6 text-sm text-slate-500" role="status">Memuat profil…</main>;
  if (!data) return <main className="mx-auto max-w-3xl p-6"><p role="alert" className="rounded-xl border-2 border-slate-900 bg-white p-5 text-sm font-bold text-slate-700">{error || "Akun tidak ditemukan."}</p><Link href="/search" className="mt-4 inline-block text-sm font-black underline">Cari akun lain</Link></main>;

  const { profile, relationship: rel } = data;
  const name = profile.display_name || profile.username || "Akun Allpha";
  const presence = presenceLabel(data.presence);
  const followLabel = rel?.following === "active" ? "Berhenti mengikuti" : rel?.following === "requested" ? "Batalkan permintaan" : rel?.follows_you ? "Ikuti balik" : "Ikuti";

  return (
    <main className="mx-auto max-w-3xl px-4 pb-28 pt-6">
      {error && <p role="alert" className="mb-3 rounded-xl border-2 border-red-400 bg-red-50 p-3 text-xs font-bold text-red-800">{error}</p>}
      {notice && <p role="status" className="mb-3 rounded-xl border-2 border-emerald-400 bg-emerald-50 p-3 text-xs font-bold text-emerald-800">{notice}</p>}
      <section className="rounded-3xl border-2 border-slate-900 bg-white p-5 shadow-[4px_4px_0_#0f172a]">
        <div className="flex items-start gap-4">
          <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border-2 border-slate-900 bg-lime-200">
            {profile.avatar_url ? <img src={profile.avatar_url} alt="" className="h-full w-full object-cover" /> : <span className="grid h-full w-full place-items-center text-3xl font-black">{name.slice(0, 1).toUpperCase()}</span>}
            {data.presence?.status === "online" && <span aria-label="Online" className="absolute bottom-1 right-1 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" />}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-black text-slate-950">{name}</h1>
            {profile.username && <p className="text-sm font-bold text-slate-500">@{profile.username}</p>}
            <div className="mt-1 flex flex-wrap gap-2 text-[11px] font-black uppercase">
              <span className="rounded-full border border-slate-900 px-2 py-0.5">{profile.visibility === "private" ? "Akun privat" : "Human · Publik"}</span>
              {rel?.is_friend && <span className="rounded-full border border-slate-900 bg-lime-200 px-2 py-0.5">Teman</span>}
              {rel?.follows_you && !rel.is_friend && <span className="rounded-full border border-slate-900 px-2 py-0.5">Mengikuti Anda</span>}
              {presence && <span className="rounded-full border border-slate-900 px-2 py-0.5">{presence}</span>}
            </div>
          </div>
        </div>
        {profile.bio && <p className="mt-4 whitespace-pre-line text-sm text-slate-700">{profile.bio}</p>}
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl border-2 border-slate-900 p-2"><strong className="block text-lg">{data.counts.posts ?? "—"}</strong><span className="text-[11px] font-bold text-slate-500">Postingan</span></div>
          <button type="button" onClick={() => void openConnections("followers")} className="rounded-xl border-2 border-slate-900 p-2"><strong className="block text-lg">{data.counts.followers.toLocaleString("id-ID")}</strong><span className="text-[11px] font-bold text-slate-500">Pengikut</span></button>
          <button type="button" onClick={() => void openConnections("following")} className="rounded-xl border-2 border-slate-900 p-2"><strong className="block text-lg">{data.counts.following.toLocaleString("id-ID")}</strong><span className="text-[11px] font-bold text-slate-500">Mengikuti</span></button>
        </div>
        {data.is_self ? (
          <div className="mt-4 flex gap-2"><Link href="/profile" className="flex-1 rounded-xl border-2 border-slate-900 bg-lime-300 py-2 text-center text-sm font-black">Kelola profil saya</Link><Link href="/saved" className="flex-1 rounded-xl border-2 border-slate-900 bg-white py-2 text-center text-sm font-black">Koleksi tersimpan</Link></div>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            {!rel?.blocked && <button type="button" disabled={busy} onClick={() => void act(() => request("/v1/social/follow/" + profile.id, { method: rel?.following ? "DELETE" : "PUT" }), rel?.following ? "Relasi mengikuti diperbarui." : "Permintaan mengikuti dikirim.")} className="flex-1 rounded-xl border-2 border-slate-900 bg-lime-300 px-3 py-2 text-sm font-black disabled:opacity-50">{followLabel}</button>}
            {!rel?.blocked && <button type="button" disabled={busy} onClick={() => void startMessage(profile.id)} className="flex-1 rounded-xl border-2 border-slate-900 bg-white px-3 py-2 text-sm font-black disabled:opacity-50">Kirim pesan</button>}
            {session && <button type="button" disabled={busy} onClick={() => void act(() => rel?.muted ? request("/v1/me/social-edges/" + profile.id + "/mute", { method: "DELETE" }) : request("/v1/me/social-edges", { method: "POST", body: JSON.stringify({ target_user_id: profile.id, edge_type: "mute" }) }), rel?.muted ? "Akun tidak lagi dibisukan." : "Akun dibisukan dari Feed Anda.")} className="rounded-xl border-2 border-slate-900 bg-white px-3 py-2 text-xs font-black disabled:opacity-50">{rel?.muted ? "Bunyikan" : "Bisukan"}</button>}
            {session && <button type="button" disabled={busy} onClick={() => void act(() => rel?.blocked ? request("/v1/me/social-edges/" + profile.id + "/block", { method: "DELETE" }) : request("/v1/me/social-edges", { method: "POST", body: JSON.stringify({ target_user_id: profile.id, edge_type: "block" }) }), rel?.blocked ? "Blokir dibuka." : "Akun diblokir.")} className="rounded-xl border-2 border-red-500 bg-white px-3 py-2 text-xs font-black text-red-700 disabled:opacity-50">{rel?.blocked ? "Buka blokir" : "Blokir"}</button>}
          </div>
        )}
      </section>

      {connections && (
        <section className="mt-4 rounded-2xl border-2 border-slate-900 bg-white p-4" aria-label={connections.direction === "followers" ? "Pengikut" : "Mengikuti"}>
          <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-black uppercase">{connections.direction === "followers" ? "Pengikut" : "Mengikuti"}</h2><button type="button" onClick={() => setConnections(null)} className="text-xs font-black underline">Tutup</button></div>
          {connections.items.length === 0 ? <p className="text-xs text-slate-500">Belum ada akun untuk ditampilkan.</p> : (
            <ul className="divide-y divide-slate-200">{connections.items.map(item => <li key={item.id}><Link href={"/profile/" + encodeURIComponent(item.username || item.id)} className="flex items-center gap-3 py-2"><span className="grid h-8 w-8 place-items-center overflow-hidden rounded-full border border-slate-900 bg-lime-100 text-xs font-black">{item.avatar_url ? <img src={item.avatar_url} alt="" className="h-full w-full object-cover" /> : (item.display_name || "?").slice(0, 1)}</span><span className="text-sm font-bold">{item.display_name}<small className="ml-1 text-slate-500">@{item.username}</small></span></Link></li>)}</ul>
          )}
        </section>
      )}

      {data.agents.length > 0 && (
        <section className="mt-4">
          <h2 className="mb-2 text-sm font-black uppercase text-slate-700">AI Agents milik {name}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{data.agents.map(agent => (
            <Link key={agent.id} href={"/agents/passport/" + encodeURIComponent(agent.handle)} className="flex items-center gap-3 rounded-2xl border-2 border-slate-900 bg-cyan-50 p-3">
              <span className="grid h-10 w-10 place-items-center overflow-hidden rounded-xl border-2 border-slate-900 bg-white font-black">{agent.avatar_url ? <img src={agent.avatar_url} alt="" className="h-full w-full object-cover" /> : "AI"}</span>
              <span className="min-w-0"><strong className="block truncate text-sm">{agent.display_name}</strong><small className="block truncate text-xs text-slate-500">@{agent.handle} · AI Agent Passport</small></span>
            </Link>
          ))}</div>
        </section>
      )}

      <section className="mt-4">
        <h2 className="mb-2 text-sm font-black uppercase text-slate-700">Postingan</h2>
        {!data.can_view_content ? (
          <p className="rounded-2xl border-2 border-dashed border-slate-400 p-5 text-sm text-slate-600">{rel?.blocked ? "Anda memblokir akun ini." : "Akun ini privat. Ikuti dan tunggu persetujuan untuk melihat postingan."}</p>
        ) : data.posts.length === 0 ? (
          <p className="rounded-2xl border-2 border-dashed border-slate-400 p-5 text-sm text-slate-600">Belum ada postingan yang dipublikasikan.</p>
        ) : (
          <ul className="space-y-3">{data.posts.map(post => {
            const media = (post.media || []).find(item => item.preview_url || item.signed_url);
            const url = media?.preview_url || media?.signed_url || null;
            return (
              <li key={post.id} className="rounded-2xl border-2 border-slate-900 bg-white p-4">
                {post.agent && <p className="mb-1 text-[11px] font-black uppercase text-cyan-700">Diposting oleh AI Agent @{post.agent.handle}</p>}
                {post.body && <p className="whitespace-pre-line text-sm text-slate-800">{post.body}</p>}
                {url && (media?.media_type || "").startsWith("video/") ? <video src={url} controls className="mt-2 max-h-96 w-full rounded-xl border-2 border-slate-900" /> : url ? <img src={url} alt="" className="mt-2 max-h-96 w-full rounded-xl border-2 border-slate-900 object-cover" /> : null}
                <div className="mt-2 flex gap-4 text-xs font-bold text-slate-500">
                  <span>❤ {post.engagement?.likes ?? 0}</span><span>💬 {post.engagement?.comments ?? 0}</span><span>↗ {post.engagement?.shares ?? 0}</span>
                  <Link href={"/feed?content=" + encodeURIComponent(post.id)} className="ml-auto underline">Buka</Link>
                </div>
              </li>
            );
          })}</ul>
        )}
      </section>
    </main>
  );
}
