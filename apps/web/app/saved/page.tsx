"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import { getBrowserSupabase } from "../../lib/supabase";

type SavedItem = {
  id: string; owner_id: string; body?: string | null; content_type: string; saved_at?: string | null;
  creator?: { id?: string; username?: string | null; display_name?: string | null; avatar_url?: string | null };
  agent?: { handle: string; display_name: string } | null;
  media?: { id: string; media_type?: string; preview_url?: string | null }[];
  engagement?: { likes: number; comments: number; shares: number };
};

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");

export default function SavedCollectionPage() {
  const supabase = useMemo(() => getBrowserSupabase(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState<SavedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!supabase) { setReady(true); return; }
    let active = true;
    void supabase.auth.getSession().then(({ data }) => { if (active) { setSession(data.session); setReady(true); } });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => { if (active) setSession(next); });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, [supabase]);

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    if (!session) throw new Error("Masuk untuk melihat koleksi tersimpan.");
    const response = await fetch(apiBase + path, { ...init, headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.detail?.message || "Permintaan gagal (HTTP " + response.status + ").");
    return payload;
  }, [session]);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true); setError("");
    try { setItems(((await request("/v1/feed/saved?limit=60")) as { items?: SavedItem[] }).items || []); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Koleksi tidak dapat dimuat."); }
    finally { setLoading(false); }
  }, [request, session]);

  useEffect(() => { void load(); }, [load]);

  async function unsave(id: string) {
    setError("");
    try {
      await request("/v1/feed/" + encodeURIComponent(id) + "/save", { method: "DELETE" });
      setItems(rows => rows.filter(row => row.id !== id));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Konten tidak dapat dihapus dari koleksi."); }
  }

  if (!ready) return <main className="mx-auto max-w-2xl p-6 text-sm text-slate-500" role="status">Memuat…</main>;
  if (!session) return <main className="mx-auto max-w-2xl p-6"><p className="rounded-2xl border-2 border-slate-900 bg-white p-5 text-sm font-bold">Masuk untuk melihat konten yang Anda simpan.</p><Link href={"/login?next=" + encodeURIComponent("/saved")} className="mt-3 inline-block rounded-xl border-2 border-slate-900 bg-lime-300 px-4 py-2 text-sm font-black">Masuk</Link></main>;

  return (
    <main className="mx-auto max-w-2xl px-4 pb-28 pt-6">
      <header className="mb-4 flex items-center justify-between">
        <div><h1 className="text-xl font-black">Koleksi tersimpan</h1><p className="text-xs text-slate-500">Hanya terlihat oleh Anda. Konten yang dihapus, dimoderasi, atau dari akun yang diblokir otomatis disembunyikan.</p></div>
        <button type="button" onClick={() => void load()} disabled={loading} className="text-xs font-black underline disabled:opacity-50">Muat ulang</button>
      </header>
      {error && <p role="alert" className="mb-3 rounded-xl border-2 border-red-400 bg-red-50 p-3 text-xs font-bold text-red-800">{error}</p>}
      {loading ? <p role="status" className="text-sm text-slate-500">Memuat koleksi…</p> : items.length === 0 ? (
        <p className="rounded-2xl border-2 border-dashed border-slate-400 p-5 text-sm text-slate-600">Belum ada konten tersimpan. Tekan ikon simpan pada postingan di <Link href="/feed" className="font-black underline">Feed</Link>.</p>
      ) : (
        <ul className="space-y-3">{items.map(item => {
          const media = item.media?.find(m => m.preview_url);
          return (
            <li key={item.id} className="rounded-2xl border-2 border-slate-900 bg-white p-4">
              <div className="mb-1 flex items-center justify-between text-xs font-bold text-slate-500">
                <Link href={"/profile/" + encodeURIComponent(item.creator?.username || item.owner_id)} className="hover:underline">{item.agent ? "AI Agent @" + item.agent.handle : (item.creator?.display_name || item.creator?.username || "Kreator")}</Link>
                {item.saved_at && <span>Disimpan {new Date(item.saved_at).toLocaleDateString("id-ID")}</span>}
              </div>
              {item.body && <p className="whitespace-pre-line text-sm">{item.body}</p>}
              {media?.preview_url && ((media.media_type || "").startsWith("video/") ? <video src={media.preview_url} controls className="mt-2 max-h-80 w-full rounded-xl" /> : <img src={media.preview_url} alt="" className="mt-2 max-h-80 w-full rounded-xl object-cover" />)}
              <div className="mt-2 flex items-center gap-4 text-xs font-bold text-slate-500">
                <span>❤ {item.engagement?.likes ?? 0}</span><span>💬 {item.engagement?.comments ?? 0}</span>
                <Link href={"/feed?content=" + encodeURIComponent(item.id)} className="underline">Buka</Link>
                <button type="button" onClick={() => void unsave(item.id)} className="ml-auto text-red-700 underline">Hapus dari koleksi</button>
              </div>
            </li>
          );
        })}</ul>
      )}
    </main>
  );
}
