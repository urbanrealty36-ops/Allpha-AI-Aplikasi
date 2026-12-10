"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserSupabase } from "../../../lib/supabase";

type Bucket = { key: string; requests: number; usage_units: number; cost_microunits: number; display_name?: string | null };
type Usage = {
  window_days: number;
  totals: { requests: number; usage_units: number; cost_microunits: number };
  by_agent: Bucket[]; by_model: Bucket[]; by_day: Bucket[];
  cost_unit: string | null;
  quota: { daily_limit: number; used_today: number; remaining_today: number };
  credits: { available_credits: number; reserved_credits: number } | null;
  truncated: boolean;
};

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");
const number = (value: number) => value.toLocaleString("id-ID");

export default function AiUsagePage() {
  const supabase = useMemo(() => getBrowserSupabase(), []);
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "signed_out" | "error">("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!supabase) { setState("error"); setError("Konfigurasi autentikasi belum tersedia."); return; }
    let active = true;
    setState("loading");
    void supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) { if (active) setState("signed_out"); return; }
      try {
        const response = await fetch(apiBase + `/v1/me/ai-usage?days=${days}`, { headers: { Authorization: "Bearer " + data.session.access_token, Accept: "application/json" }, cache: "no-store" });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error?.message || body?.detail?.message || `HTTP ${response.status}`);
        }
        const body = await response.json() as Usage;
        if (active) { setUsage(body); setState("ready"); }
      } catch (cause) {
        if (active) { setError(cause instanceof Error ? cause.message : "Data penggunaan tidak dapat dimuat."); setState("error"); }
      }
    });
    return () => { active = false; };
  }, [supabase, days]);

  if (state === "signed_out") return <main className="mx-auto max-w-2xl p-6"><h1 className="text-xl font-bold">Penggunaan AI</h1><p className="mt-3 text-sm">Masuk untuk melihat penggunaan AI Anda.</p><Link className="mt-4 inline-flex rounded-xl bg-blue-600 px-4 py-2 text-white" href="/login">Masuk</Link></main>;

  return <main className="mx-auto max-w-2xl space-y-4 p-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div><h1 className="text-xl font-black">Penggunaan AI</h1><p className="text-sm text-slate-600">Token, biaya, kuota dan AI Credits dari pencatatan Model Router.</p></div>
      <label className="text-sm font-semibold">Periode <select value={days} onChange={event => setDays(Number(event.target.value))} className="rounded-lg border-2 border-slate-900 px-2 py-1"><option value={7}>7 hari</option><option value={30}>30 hari</option><option value={90}>90 hari</option></select></label>
    </header>
    {state === "loading" && <p role="status" className="text-sm text-slate-600">Memuat penggunaan…</p>}
    {state === "error" && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {state === "ready" && usage && <>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Permintaan AI", number(usage.totals.requests)],
          ["Unit penggunaan", number(usage.totals.usage_units)],
          ["Biaya tercatat", number(usage.totals.cost_microunits) + (usage.cost_unit ? " " + usage.cost_unit : "")],
          ["AI Credits", usage.credits ? number(usage.credits.available_credits) : "–"],
        ].map(([label, value]) => <div key={label} className="rounded-2xl border-2 border-slate-900 bg-white p-3 shadow-[2px_2px_0px_#0f172a]"><p className="text-xs font-semibold text-slate-600">{label}</p><p className="text-lg font-black">{value}</p></div>)}
      </section>
      <p className="text-sm">Kuota Ask AI hari ini: <strong>{usage.quota.used_today}</strong> dari {usage.quota.daily_limit} pesan (sisa {usage.quota.remaining_today}).{usage.credits && usage.credits.reserved_credits > 0 ? ` ${number(usage.credits.reserved_credits)} kredit sedang direservasi.` : ""}</p>
      {usage.totals.requests === 0 && <p className="rounded-xl border-2 border-dashed border-slate-400 p-4 text-sm text-slate-600">Belum ada penggunaan AI pada periode ini. <Link className="underline" href="/ask-ai">Mulai Tanya AI</Link>.</p>}
      {[["Per Agent", usage.by_agent], ["Per model", usage.by_model], ["Per hari", usage.by_day]].map(([title, rows]) => (rows as Bucket[]).length > 0 && <section key={title as string}>
        <h2 className="mb-2 text-sm font-black">{title as string}</h2>
        <table className="w-full text-left text-sm"><thead><tr className="text-xs text-slate-500"><th>Nama</th><th>Permintaan</th><th>Unit</th><th>Biaya</th></tr></thead>
          <tbody>{(rows as Bucket[]).map(row => <tr key={row.key} className="border-t border-slate-200"><td className="py-1">{row.display_name || row.key}</td><td>{number(row.requests)}</td><td>{number(row.usage_units)}</td><td>{number(row.cost_microunits)}</td></tr>)}</tbody></table>
      </section>)}
      {usage.truncated && <p className="text-xs text-amber-700">Data dibatasi 2.000 catatan terbaru.</p>}
    </>}
  </main>;
}
