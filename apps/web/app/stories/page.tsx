"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import { getBrowserSupabase } from "../../lib/supabase";
import { uploadContentMedia } from "../../lib/resumable-media-upload";
import StoriesViewerModal, { STORY_REACTIONS, type StoryItem } from "../../components/reference-ui/StoriesViewerModal";
type StoryMedia = { id: string; filename: string; media_type: string; preview_url?: string | null };
type Story = {
  id: string; owner_id: string; body: string; content_type: string; visibility: string;
  status: string; moderation_status: string; version: number; created_at: string;
  published_at?: string | null; expires_at?: string | null; media?: StoryMedia[];
  creator?: { username?: string | null; display_name?: string | null; avatar_url?: string | null };
  viewer_seen?: boolean; viewer_reaction?: string | null; view_count?: number; discovery_group?: string;
};
type StoryActivity = {
  story_id: string; view_count: number; reaction_counts: Record<string, number>;
  viewers: { user: { id: string; username?: string | null; display_name?: string | null } | null; last_viewed_at: string; reaction?: string | null }[];
  replies: { id: string; user: { id: string; username?: string | null; display_name?: string | null } | null; body: string; created_at: string }[];
};
const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");

async function messageFor(response: Response) {
  try { const data = await response.json(); return data?.error?.message ?? data?.detail?.message ?? `Permintaan gagal (HTTP ${response.status}).`; }
  catch { return `Permintaan gagal (HTTP ${response.status}).`; }
}

export default function StoriesPage() {
  const supabase = useMemo(() => getBrowserSupabase(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [mine, setMine] = useState<Story[]>([]);
  const [active, setActive] = useState<Story[]>([]);
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"public" | "followers" | "private">("public");
  const [ttl, setTtl] = useState(24);
  const [file, setFile] = useState<File | null>(null);
  const [draftId, setDraftId] = useState("");
  const [uploadId, setUploadId] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(null);
  const [activity, setActivity] = useState<StoryActivity | null>(null);
  const viewedStories = useRef(new Set<string>());
  const sessionEpoch = useRef(0);
  const reloadSequence = useRef(0);
  const sessionUserId = useRef<string | null>(null);

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (!session && method !== "GET") throw new Error("Masuk terlebih dahulu untuk mengubah Stories.");
    const headers = new Headers(init.headers);
    if (session) headers.set("Authorization", "Bearer " + session.access_token);
    headers.set("Accept", "application/json");
    if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(apiBase + path, { ...init, headers, cache: "no-store" });
    if (!response.ok) throw new Error(await messageFor(response));
    return response.status === 204 ? null : response.json();
  }, [session]);

  const reload = useCallback(async () => {
    const epoch = sessionEpoch.current;
    const sequence = ++reloadSequence.current;
    setLoading(true); setError("");
    try {
      const activeResult = await request("/v1/stories?limit=100") as { items?: Story[] };
      if (epoch !== sessionEpoch.current || sequence !== reloadSequence.current) return;
      setActive(activeResult.items ?? []);
      if (session) {
        const mineResult = await request("/v1/stories/mine?limit=50") as { items?: Story[] };
        if (epoch !== sessionEpoch.current || sequence !== reloadSequence.current) return;
        setMine(mineResult.items ?? []);
      } else {
        setMine([]);
      }
    } catch (cause) {
      if (epoch === sessionEpoch.current && sequence === reloadSequence.current) {
        setError(cause instanceof Error ? cause.message : "Stories belum dapat dimuat.");
      }
    } finally {
      if (epoch === sessionEpoch.current && sequence === reloadSequence.current) setLoading(false);
    }
  }, [request, session]);

  useEffect(() => {
    let alive = true;
    let authEventSeen = false;
    const applySession = (next: Session | null) => {
      if (!alive) return;
      const nextUserId = next?.user.id ?? null;
      if (sessionUserId.current !== nextUserId) {
        sessionUserId.current = nextUserId;
        sessionEpoch.current += 1;
        reloadSequence.current += 1;
        setActive([]);
        setMine([]);
        setError("");
        setNotice("");
        setSelectedStoryId(null);
      }
      setSession(next);
      if (!next) setLoading(false);
    };
    if (!supabase) {
      applySession(null);
      return () => { alive = false; };
    }
    void supabase.auth.getSession().then(({ data }) => {
      if (alive && !authEventSeen) applySession(data.session);
    }).catch(() => {
      if (alive && !authEventSeen) { setSession(null); setLoading(false); }
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      authEventSeen = true;
      applySession(next);
    });
    return () => { alive = false; data.subscription.unsubscribe(); };
  }, [supabase]);
  useEffect(() => { void reload(); }, [session, reload]);
  useEffect(() => {
    const storyId = new URLSearchParams(window.location.search).get("story");
    if (storyId) setSelectedStoryId(storyId);
  }, []);

  async function createStory(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() && !file && !draftId) { setError("Isi teks atau pilih gambar/video terlebih dahulu."); return; }
    setBusy(true); setError(""); setNotice(""); setUploadProgress(0);
    try {
      let storyId = draftId;
      let createdItem: Story | null = null;
      if (!storyId) {
        const created = await request("/v1/stories", {
          method: "POST",
          body: JSON.stringify({ body: body.trim(), visibility, expires_after_hours: ttl }),
        }) as { item: Story };
        storyId = created.item.id;
        createdItem = created.item;
        setDraftId(storyId);
      } else {
        const mineResult = await request("/v1/stories/mine?limit=50") as { items?: Story[] };
        createdItem = mineResult.items?.find(item => item.id === storyId) ?? null;
        if (!createdItem) throw new Error("Draft Story yang dilanjutkan tidak ditemukan pada akun ini.");
      }
      if (!storyId) throw new Error("Draft Story tidak memiliki ID konten kanonis.");
      if (file) {
        const key = uploadId || crypto.randomUUID();
        setUploadId(key);
        await uploadContentMedia(request, storyId, file, key, setUploadProgress);
      }
      const submitted = await request("/v1/content/" + encodeURIComponent(storyId) + "/publish", { method: "POST" }) as { item?: Story; message?: string };
      setBody(""); setFile(null); setDraftId(""); setUploadId(""); setUploadProgress(0);
      const picker = document.getElementById("story-media") as HTMLInputElement | null;
      if (picker) picker.value = "";
      const status = submitted.item?.status ?? createdItem?.status ?? "unknown";
      const moderation = submitted.item?.moderation_status ?? createdItem?.moderation_status ?? "unknown";
      setNotice(submitted.message
        ? `${submitted.message} Status: ${status}; moderasi: ${moderation}.`
        : `Story diterima API. Status: ${status}; moderasi: ${moderation}.`);
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Story tidak dapat disimpan."); }
    finally { setBusy(false); }
  }

  async function archive(story: Story) {
    setBusy(true); setError(""); setNotice("");
    try {
      await request("/v1/stories/" + encodeURIComponent(story.id), { method: "DELETE" });
      setNotice("Story diarsipkan.");
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Story tidak dapat diarsipkan."); }
    finally { setBusy(false); }
  }

  const selectedStory = active.find(story => story.id === selectedStoryId) ?? null;
  const storyItems: StoryItem[] = active.map(story => {
    const media = story.media?.find(item => item.preview_url && (item.media_type.startsWith("image/") || item.media_type.startsWith("video/")));
    return {
      id: story.id,
      creatorName: story.creator?.display_name || story.creator?.username || "Kreator",
      creatorHandle: story.creator?.username ? "@" + story.creator.username : "",
      creatorAvatar: story.creator?.avatar_url || "/icon.svg",
      isAiAgent: false,
      mediaUrl: media?.preview_url || "",
      mediaType: media?.media_type || "",
      caption: story.body || "",
      timestamp: new Date(story.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }),
      ownerId: story.owner_id,
      viewerReaction: story.viewer_reaction ?? null,
    };
  });
  const openStory = (storyId: string) => {
    setSelectedStoryId(storyId);
    window.history.replaceState(null, "", "/stories?story=" + encodeURIComponent(storyId));
  };
  const markViewed = useCallback((storyId: string) => {
    if (!session || viewedStories.current.has(storyId)) return;
    const story = active.find(item => item.id === storyId);
    if (!story || story.owner_id === session.user.id) return;
    viewedStories.current.add(storyId);
    setActive(rows => rows.map(row => row.id === storyId ? { ...row, viewer_seen: true } : row));
    void request("/v1/stories/" + encodeURIComponent(storyId) + "/view", { method: "POST" }).catch(() => { viewedStories.current.delete(storyId); });
  }, [active, request, session]);
  async function reactToStory(storyId: string, reaction: string | null) {
    if (reaction) await request("/v1/stories/" + encodeURIComponent(storyId) + "/reaction", { method: "PUT", body: JSON.stringify({ reaction }) });
    else await request("/v1/stories/" + encodeURIComponent(storyId) + "/reaction", { method: "DELETE" });
    setActive(rows => rows.map(row => row.id === storyId ? { ...row, viewer_reaction: reaction } : row));
  }
  async function loadActivity(storyId: string) {
    setError("");
    try { setActivity(await request("/v1/stories/" + encodeURIComponent(storyId) + "/activity") as StoryActivity); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Aktivitas Story tidak dapat dimuat."); }
  }
  const closeStory = () => {
    setSelectedStoryId(null);
    window.history.replaceState(null, "", "/stories");
  };

  async function sendStoryReply(storyId: string, ownerId: string, message: string) {
    if (!session) throw new Error("Masuk terlebih dahulu untuk membalas Story.");
    if (ownerId === session.user.id) throw new Error("Anda tidak dapat membalas Story milik sendiri.");
    await request("/v1/stories/" + encodeURIComponent(storyId) + "/replies", { method: "POST", body: JSON.stringify({ body: message }) });
    setNotice("Balasan Story terkirim ke pemilik Story.");
  }

  return (
    <>
      <main className="allpha-page allpha-stories-page mx-auto min-h-screen w-full max-w-4xl px-4 py-6 text-slate-900 dark:text-slate-100 sm:px-6">
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-700 dark:text-cyan-300">Allpha Universe</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Stories & Moments</h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Momen sementara dengan audience scope dan waktu kedaluwarsa yang ditegakkan server. Story baru masuk moderasi sebelum ditampilkan.</p>
      </header>
      {selectedStoryId && !selectedStory && <p role="status" className="mb-6 rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">{loading ? "Memuat Story…" : "Story tidak tersedia untuk publik, sudah kedaluwarsa, atau tidak ditemukan."}</p>}
      {!session ? <>
        <section className="mb-6 rounded-2xl border-2 border-slate-900 bg-white p-4 shadow-[3px_3px_0px_#0f172a] dark:bg-slate-900"><h2 className="text-sm font-black">Temukan Stories publik</h2><p className="my-2 text-xs leading-5 text-slate-600 dark:text-slate-300">Lihat momen publik dari kreator yang belum Anda ikuti. Masuk atau daftar untuk membuat Story dan menggunakan fitur akun.</p><div className="flex gap-2"><Link className="rounded-xl border-2 border-slate-900 bg-sky-300 px-3 py-2 text-xs font-black text-slate-950" href={"/login?next=" + encodeURIComponent("/stories")}>Masuk</Link><Link className="rounded-xl border-2 border-slate-900 px-3 py-2 text-xs font-black" href={"/login?next=" + encodeURIComponent("/stories")}>Daftar</Link></div></section>
        {error && <p role="alert" className="mb-4 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <section className="mb-8"><div className="mb-3 flex items-center justify-between"><h2 className="text-xl font-semibold">Stories publik</h2><button onClick={() => void reload()} disabled={loading} className="text-sm text-cyan-600 hover:underline">Muat ulang</button></div>
          {loading ? <p role="status" className="text-sm text-slate-500">Memuat Stories publik…</p> : active.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-500">Belum ada Story publik yang tersedia.</p> : <div className="grid gap-3 sm:grid-cols-2">{active.map(story => <button type="button" key={story.id} onClick={() => { setSelectedStoryId(story.id); window.history.replaceState(null, "", "/stories?story=" + encodeURIComponent(story.id)); }} className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-cyan-500 dark:bg-slate-900 dark:border-slate-700"><div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs font-semibold uppercase text-cyan-600">{story.creator?.display_name || story.creator?.username || "Kreator publik"}</span><span className="text-xs text-slate-500">Publik</span></div>{story.media?.find(media => media.preview_url && media.media_type.startsWith("image/"))?.preview_url && <img src={story.media.find(media => media.preview_url && media.media_type.startsWith("image/"))?.preview_url || ""} alt="" className="mb-3 max-h-56 w-full rounded-xl object-cover" />}{story.body && <p className="line-clamp-3 whitespace-pre-wrap text-sm">{story.body}</p>}<span className="mt-3 inline-block text-xs font-semibold text-cyan-700">Buka Story →</span></button>)}</div>}
        </section>
      </> : <>
        <form id="story-create-form" onSubmit={createStory} className="mb-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
          <h2 className="text-lg font-semibold">Bagikan momen</h2>
          <textarea aria-label="Isi Story" value={body} onChange={e => setBody(e.target.value)} maxLength={2000} rows={4} className="w-full rounded-xl border border-slate-300 bg-transparent p-3 text-sm dark:border-slate-600" placeholder="Apa yang sedang terjadi? (opsional jika ada media)" />
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm">Audience
              <select value={visibility} onChange={e => setVisibility(e.target.value as typeof visibility)} className="mt-1 block w-full rounded-xl border border-slate-300 bg-transparent p-3 dark:border-slate-600">
                <option value="public">Publik</option><option value="followers">Pengikut</option><option value="private">Pribadi (draft pemilik)</option>
              </select>
            </label>
            <label className="text-sm">Kedaluwarsa
              <select value={ttl} onChange={e => setTtl(Number(e.target.value))} className="mt-1 block w-full rounded-xl border border-slate-300 bg-transparent p-3 dark:border-slate-600">
                <option value={6}>6 jam</option><option value={12}>12 jam</option><option value={24}>24 jam</option><option value={48}>48 jam</option><option value={72}>72 jam</option><option value={168}>7 hari</option>
              </select>
            </label>
            <label className="text-sm">Gambar / video
              <input id="story-media" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" onChange={e => { const next = e.target.files?.[0] ?? null; const same = Boolean(file && next && file.name === next.name && file.size === next.size && file.type === next.type); setFile(next); if (!next) setUploadId(""); else if (!same) setUploadId(crypto.randomUUID()); }} className="mt-1 block w-full text-sm" />
            </label>
          </div>
          {file && <p className="text-xs text-slate-500">{file.name} · {(file.size / 1048576).toFixed(2)} MB</p>}
          {uploadProgress > 0 && <p className="text-xs text-slate-500">Unggah resumable: {uploadProgress}%</p>}
          <button disabled={busy} className="rounded-xl bg-indigo-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-50">{busy ? "Mengirim…" : draftId ? "Lanjutkan draft Story" : "Kirim ke moderasi"}</button>
        </form>
        {error && <p role="alert" className="mb-4 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
        {notice && <p role="status" className="mb-4 rounded-xl border border-emerald-300 p-3 text-sm">{notice}</p>}
        <section className="mb-8">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-xl font-semibold">Momen aktif</h2><button onClick={() => void reload()} disabled={loading || busy} className="text-sm text-cyan-600 hover:underline">Muat ulang</button></div>
          {loading ? <p className="text-sm text-slate-500">Memuat Stories…</p> : active.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-500">Belum ada Story aktif yang dapat Anda lihat.</p> : <div className="grid gap-3 sm:grid-cols-2">{active.map(story => { const own = story.owner_id === session.user.id; return <article key={story.id} className={"rounded-2xl border-2 p-4 dark:border-slate-700 " + (story.viewer_seen || own ? "border-slate-200" : "border-cyan-500")}><div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs font-semibold uppercase text-cyan-600">{own ? "Story Anda" : (story.creator?.display_name || story.creator?.username || "Kreator")} · {story.visibility}</span><span className="text-xs text-slate-500">{story.expires_at ? "Berakhir " + new Date(story.expires_at).toLocaleString("id-ID") : "Expiry belum tersedia"}</span></div><p className="line-clamp-3 whitespace-pre-wrap text-sm">{story.body || "Momen media"}</p><div className="mt-3 flex flex-wrap items-center gap-3 text-xs font-semibold"><button type="button" onClick={() => openStory(story.id)} className="text-cyan-700 hover:underline">{story.viewer_seen || own ? "Lihat lagi →" : "Buka Story →"}</button>{!own && story.creator?.username && <Link href={"/profile/" + encodeURIComponent(story.creator.username)} className="text-slate-500 hover:underline">Profil</Link>}{story.viewer_reaction && <span aria-label="Reaksi Anda">{STORY_REACTIONS.find(r => r.key === story.viewer_reaction)?.emoji}</span>}{own && <button type="button" onClick={() => void loadActivity(story.id)} className="text-slate-600 hover:underline">👁 {story.view_count ?? 0} dilihat · Aktivitas</button>}</div></article>; })}</div>}
        {activity && <section aria-label="Aktivitas Story" className="mt-4 rounded-2xl border-2 border-slate-900 bg-white p-4 dark:bg-slate-900"><div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-black">Aktivitas Story · {activity.view_count} penonton</h3><button type="button" onClick={() => setActivity(null)} className="text-xs font-black underline">Tutup</button></div>{Object.keys(activity.reaction_counts).length > 0 && <p className="mb-2 text-sm">{Object.entries(activity.reaction_counts).map(([key, count]) => (STORY_REACTIONS.find(r => r.key === key)?.emoji || key) + " " + count).join("  ")}</p>}<h4 className="mt-2 text-xs font-black uppercase text-slate-500">Penonton</h4>{activity.viewers.length === 0 ? <p className="text-xs text-slate-500">Belum ada penonton.</p> : <ul className="text-sm">{activity.viewers.map(v => <li key={v.user?.id} className="flex justify-between py-1"><span>{v.user?.display_name || v.user?.username}</span><span className="text-xs text-slate-500">{v.reaction ? (STORY_REACTIONS.find(r => r.key === v.reaction)?.emoji || "") + " " : ""}{new Date(v.last_viewed_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span></li>)}</ul>}<h4 className="mt-3 text-xs font-black uppercase text-slate-500">Balasan</h4>{activity.replies.length === 0 ? <p className="text-xs text-slate-500">Belum ada balasan.</p> : <ul className="space-y-1 text-sm">{activity.replies.map(r => <li key={r.id}><strong>{r.user?.display_name || r.user?.username}</strong>: {r.body}</li>)}</ul>}</section>}
        </section>
        <section>
          <h2 className="mb-3 text-xl font-semibold">Stories saya</h2>
          {mine.length === 0 ? <p className="text-sm text-slate-500">Belum ada Story pada akun ini.</p> : <div className="space-y-3">{mine.map(story => <article key={story.id} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-700"><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm">{story.status} · {story.moderation_status}</strong><span className="text-xs text-slate-500">{story.expires_at ? "Expiry: " + new Date(story.expires_at).toLocaleString("id-ID") : "Expiry dimulai setelah publikasi disetujui"}</span></div><p className="mt-2 whitespace-pre-wrap text-sm">{story.body || "Momen media"}</p>{story.status !== "archived" && story.status !== "deleted" && <button disabled={busy} onClick={() => void archive(story)} className="mt-3 text-sm text-red-600 hover:underline">Arsipkan Story</button>}</article>)}</div>}
        </section>
      </>}
    </main>
      {selectedStory && <StoriesViewerModal
        isOpen
        stories={storyItems}
        initialIndex={Math.max(0, storyItems.findIndex(item => item.id === selectedStory.id))}
        currentUserId={session?.user.id}
        onClose={closeStory}
        onCreateStory={session ? async prompt => {
          setBody(prompt);
          closeStory();
          document.getElementById("story-create-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
        } : undefined}
        onSendReply={session ? sendStoryReply : undefined}
        onReact={session ? reactToStory : undefined}
        onViewed={markViewed}
      />}
    </>
  );
}
