"use client";

import { FormEvent, useCallback, useState } from "react";
import Link from "next/link";

type Session = { access_token: string; refresh_token: string; expires_at: number; user: { id: string; email?: string } };
type AuthResponse = { access_token?: string; refresh_token?: string; expires_in?: number; user?: { id: string; email?: string }; error_description?: string; msg?: string };
type Operator = { id: string; email?: string; scopes: string[] };
const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");
const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";

async function authRequest(body: Record<string, string>, grant: "password" | "refresh_token"): Promise<Session> {
  if (!supabaseUrl || !publishableKey) throw new Error("Konfigurasi Supabase public belum tersedia.");
  const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=${grant}`, { method: "POST", headers: { apikey: publishableKey, "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  const data = await response.json().catch(() => ({})) as AuthResponse;
  if (!response.ok || !data.access_token || !data.refresh_token || !data.user?.id) throw new Error(data.error_description || data.msg || "Autentikasi gagal.");
  return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + Math.max(60, data.expires_in || 3600) * 1000, user: data.user };
}
async function apiFetch(path: string, session: Session, init: RequestInit = {}) {
  let current = session;
  if (current.expires_at <= Date.now() + 30000) current = await authRequest({ refresh_token: current.refresh_token }, "refresh_token");
  const send = (token: string) => fetch(apiBase + path, { ...init, cache: "no-store", headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  let response = await send(current.access_token);
  if (response.status === 401) { current = await authRequest({ refresh_token: current.refresh_token }, "refresh_token"); response = await send(current.access_token); }
  return response;
}
async function read<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message || `Permintaan gagal (HTTP ${response.status}).`);
  return data as T;
}

type Profile = { id: string; username?: string | null; display_name?: string | null } | null;
type LiveSession = { id: string; title: string; template: string; visibility: string; status: string; media_state: string; host_user_id: string; started_at?: string | null; updated_at: string; moderation_reason?: string | null; host?: Profile; open_reports: number };
type LiveReport = { id: string; session_id: string; reporter_user_id: string; target_user_id?: string | null; chat_message_id?: string | null; category: string; details?: string | null; status: string; created_at: string };
const ACTIVE = ["planned", "preparing", "live", "paused", "reconnecting"];
const who = (p: Profile | undefined, id: string) => p?.display_name || p?.username || id.slice(0, 8);

export default function LiveStageGovernancePage() {
  const [session, setSession] = useState<Session | null>(null);
  const [operator, setOperator] = useState<Operator | null>(null);
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [scope, setScope] = useState<"active" | "all">("active");
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");

  const load = useCallback(async (active: Session, which: "active" | "all") => {
    const [s, r] = await Promise.all([
      read<{ items: LiveSession[] }>(await apiFetch(`/v1/admin/live/sessions?status=${which}&limit=100`, active)),
      read<{ items: LiveReport[] }>(await apiFetch("/v1/admin/live/reports?status=open", active)),
    ]);
    setSessions(Array.isArray(s.items) ? s.items : []);
    setReports(Array.isArray(r.items) ? r.items : []);
  }, []);

  const verify = useCallback(async (active: Session) => {
    const result = await read<{ operator: Operator }>(await apiFetch("/v1/admin/operator/access", active));
    setOperator(result.operator);
    if (!result.operator.scopes.includes("platform:content.moderate")) throw new Error("Scope platform:content.moderate diperlukan untuk mengawasi Live Stage.");
    await load(active, "active");
  }, [load]);

  async function login(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try { const active = await authRequest({ email: email.trim(), password }, "password"); setSession(active); setPassword(""); await verify(active); }
    catch (cause) { setSession(null); setOperator(null); setError(cause instanceof Error ? cause.message : "Login operator gagal."); }
    finally { setBusy(false); }
  }

  async function guarded(label: string, fn: (active: Session) => Promise<void>, done: string) {
    if (!session) return;
    setBusy(true); setError(""); setNotice("");
    try { await fn(session); setNotice(done); await load(session, scope); }
    catch (cause) { setError(cause instanceof Error ? cause.message : `${label} gagal.`); }
    finally { setBusy(false); }
  }

  function stop(item: LiveSession) {
    const reason = (reasons[item.id] || "").trim();
    if (reason.length < 3) { setError("Tulis alasan penghentian (minimal 3 karakter)."); return; }
    if (!window.confirm(`Hentikan "${item.title}" sekarang? Semua peserta diputus dari panggung dan ruang media.`)) return;
    void guarded("Penghentian", async active => {
      await read(await apiFetch(`/v1/admin/live/sessions/${item.id}/stop`, active, { method: "POST", body: JSON.stringify({ reason }) }));
    }, "Sesi dihentikan oleh operator dan dicatat di audit.");
  }

  function review(item: LiveReport, status: "dismissed" | "actioned") {
    void guarded("Peninjauan", async active => {
      await read(await apiFetch(`/v1/admin/live/reports/${item.id}/review`, active, { method: "POST", body: JSON.stringify({ status }) }));
    }, status === "actioned" ? "Laporan ditandai ditindaklanjuti." : "Laporan ditutup.");
  }

  const titleFor = (id: string) => sessions.find(s => s.id === id)?.title || `Sesi ${id.slice(0, 8)}`;

  return <main className="mx-auto min-h-screen w-full max-w-5xl px-5 py-8 text-slate-900 dark:text-slate-100">
    <nav className="mb-8 flex items-center justify-between gap-3"><Link href="/" className="text-sm text-blue-600 hover:underline">← Overview</Link><span className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">ENG-P25 · Live Stage</span></nav>
    <header className="mb-8"><p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-700 dark:text-cyan-300">Trust & Safety</p><h1 className="mt-2 text-3xl font-semibold tracking-tight">Live Stage</h1><p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Pantau sesi Live, hentikan siaran yang melanggar, dan tinjau laporan peserta. Memerlukan scope platform:content.moderate; setiap tindakan dicatat di audit operator.</p></header>
    {error && <p role="alert" className="mb-4 rounded-xl border border-red-300 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="mb-4 rounded-xl border border-emerald-300 p-3 text-sm text-emerald-800">{notice}</p>}
    {!session || !operator ? <form className="max-w-md space-y-4 rounded-2xl border border-slate-200 p-5 dark:border-slate-700" onSubmit={login}>
      <h2 className="text-lg font-semibold">Login operator</h2><label className="block text-sm">Email<input className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-600" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
      <label className="block text-sm">Kata sandi<input className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-600" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
      <button className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900" disabled={busy}>{busy ? "Memverifikasi…" : "Masuk & verifikasi scope"}</button>
    </form> : <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
        <span>Operator: {operator.email || operator.id}</span>
        <div className="flex items-center gap-3">
          <select aria-label="Filter sesi" className="rounded-lg border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-600" value={scope} onChange={e => { const next = e.target.value as "active" | "all"; setScope(next); void guarded("Memuat", a => load(a, next), "Daftar diperbarui."); }}>
            <option value="active">Sesi aktif</option><option value="all">Semua sesi</option>
          </select>
          <button className="text-blue-600 hover:underline" onClick={() => void guarded("Memuat", a => load(a, scope), "Daftar diperbarui.")} disabled={busy}>Muat ulang</button>
        </div>
      </div>
      <section aria-label="Sesi Live" className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Sesi ({sessions.length})</h2>
        {sessions.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">Tidak ada sesi Live untuk filter ini.</div> : <div className="space-y-3">{sessions.map(item => <article key={item.id} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-700">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-semibold">{item.title}</p><p className="mt-1 text-xs text-slate-500">Host {who(item.host, item.host_user_id)} · {item.template} · {item.visibility} · media {item.media_state} · diperbarui {new Date(item.updated_at).toLocaleString()}</p>{item.moderation_reason && <p className="mt-1 text-xs text-red-700">Alasan moderasi: {item.moderation_reason}</p>}</div>
            <div className="flex gap-2"><span className="rounded-full border border-slate-300 px-3 py-1 text-xs">{item.status}</span>{item.open_reports > 0 && <span className="rounded-full border border-amber-400 px-3 py-1 text-xs text-amber-800">{item.open_reports} laporan</span>}</div></div>
          {ACTIVE.includes(item.status) && <div className="mt-3 flex flex-wrap items-end gap-2"><label className="flex-1 text-sm">Alasan penghentian<input className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-600" value={reasons[item.id] || ""} maxLength={500} onChange={e => setReasons(c => ({ ...c, [item.id]: e.target.value }))} /></label><button className="rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy} onClick={() => stop(item)}>Hentikan sesi</button></div>}
        </article>)}</div>}
      </section>
      <section aria-label="Laporan Live">
        <h2 className="mb-3 text-lg font-semibold">Laporan terbuka ({reports.length})</h2>
        {reports.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">Tidak ada laporan Live yang menunggu.</div> : <div className="space-y-3">{reports.map(item => <article key={item.id} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-700">
          <p className="font-semibold">{item.category} · {titleFor(item.session_id)}</p>
          <p className="mt-1 text-xs text-slate-500">Pelapor {item.reporter_user_id.slice(0, 8)}{item.target_user_id ? ` · terlapor ${item.target_user_id.slice(0, 8)}` : " · seluruh sesi"}{item.chat_message_id ? ` · pesan ${item.chat_message_id.slice(0, 8)}` : ""} · {new Date(item.created_at).toLocaleString()}</p>
          {item.details && <p className="mt-2 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800">{item.details}</p>}
          <div className="mt-3 flex flex-wrap gap-2"><button className="rounded-xl border border-slate-300 px-4 py-2 text-sm dark:border-slate-600" disabled={busy} onClick={() => review(item, "dismissed")}>Tutup laporan</button><button className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900" disabled={busy} onClick={() => review(item, "actioned")}>Tandai ditindaklanjuti</button></div>
        </article>)}</div>}
      </section>
    </>}
  </main>;
}
