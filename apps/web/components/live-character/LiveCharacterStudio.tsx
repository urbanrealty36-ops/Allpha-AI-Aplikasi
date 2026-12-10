"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { liveCharacterRequest, type LiveCharacterAsset, type LiveCharacterSession } from "../../lib/live-character-api";

type OwnedAgent = { id: string; display_name: string; handle?: string; visibility: string; has_published_skill: boolean };

const STATUS_LABEL: Record<string, string> = { lobby: "Lobi", live: "Live", paused: "Jeda", ended: "Selesai", failed: "Gagal" };

export default function LiveCharacterStudio() {
  const [mine, setMine] = useState<LiveCharacterSession[]>([]);
  const [publicSessions, setPublicSessions] = useState<LiveCharacterSession[]>([]);
  const [agents, setAgents] = useState<OwnedAgent[]>([]);
  const [assets, setAssets] = useState<LiveCharacterAsset[]>([]);
  const [agentId, setAgentId] = useState("");
  const [assetKey, setAssetKey] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const createKey = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [m, p, a, c] = await Promise.all([
        liveCharacterRequest<{ items: LiveCharacterSession[] }>("/sessions?scope=mine"),
        liveCharacterRequest<{ items: LiveCharacterSession[] }>("/sessions?scope=public"),
        liveCharacterRequest<{ items: OwnedAgent[] }>("/agents"),
        liveCharacterRequest<{ items: LiveCharacterAsset[] }>("/assets?limit=200"),
      ]);
      setMine(m.items); setPublicSessions(p.items); setAgents(a.items); setAssets(c.items);
      setAgentId((current) => current || a.items.find((x) => x.has_published_skill)?.id || a.items[0]?.id || "");
      setAssetKey((current) => current || (c.items[0] ? `${c.items[0].asset_id}:${c.items[0].asset_version}` : ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Data Live AI Character tidak dapat dimuat.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selectedAsset = assets.find((a) => `${a.asset_id}:${a.asset_version}` === assetKey);
  const selectedAgent = agents.find((a) => a.id === agentId);
  const publicBlocked = Boolean(selectedAsset && !selectedAsset.publication_ready) || selectedAgent?.visibility !== "public";

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedAsset || !agentId || !title.trim()) return;
    setBusy(true); setError("");
    createKey.current = createKey.current || `lc-create:${crypto.randomUUID()}`;
    try {
      const result = await liveCharacterRequest<{ session: LiveCharacterSession }>("/sessions", {
        method: "POST",
        body: JSON.stringify({ agent_id: agentId, asset_id: selectedAsset.asset_id, asset_version: selectedAsset.asset_version,
          title: title.trim(), visibility: publicBlocked ? "private" : visibility, idempotency_key: createKey.current }),
      });
      createKey.current = null;
      window.location.assign(`/live-character/${result.session.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sesi tidak dapat dibuat.");
    } finally { setBusy(false); }
  }

  const sessionCard = (item: LiveCharacterSession) => (
    <Link key={item.id} href={`/live-character/${item.id}`} className="block rounded-xl border-2 border-slate-900 bg-white p-3 shadow-[2px_2px_0px_#0f172a] hover:bg-sky-50">
      <span className="flex items-center justify-between gap-2"><span className="text-sm font-black">{item.title}</span>
        <span className={`rounded-md border border-slate-900 px-2 py-0.5 text-[10px] font-black uppercase ${item.status === "live" ? "bg-rose-200" : "bg-slate-100"}`}>{STATUS_LABEL[item.status] || item.status}</span></span>
      <span className="mt-1 block text-xs text-slate-600">{item.agent?.display_name || "AI Agent"} · {item.visibility === "public" ? "Publik" : "Privat"}</span>
    </Link>
  );

  return (
    <main className="mx-auto w-full max-w-5xl space-y-4 px-4 py-6 text-slate-900">
      <header className="rounded-3xl border-2 border-slate-900 bg-white p-5 shadow-[3px_3px_0px_#0f172a]">
        <p className="text-xs font-black uppercase tracking-[.18em] text-sky-800">Live AI Character · Spatial 3D</p>
        <h1 className="mt-1 text-2xl font-black">Hadirkan AI Agent Anda sebagai karakter 3D</h1>
        <p className="mt-1 text-sm text-slate-600">Pilih Agent dan aset karakter GLB, lalu ajak orang mengobrol langsung dengan karakter di ruang spasial. Balasan dibuat oleh Agent Runtime Allpha.</p>
      </header>
      {error && <p role="alert" className="rounded-xl border border-rose-700 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {loading ? <p role="status" className="text-sm text-slate-600">Memuat…</p> : <>
        <form onSubmit={create} className="grid gap-3 rounded-2xl border-2 border-slate-900 bg-slate-50 p-4 md:grid-cols-2">
          <h2 className="text-base font-black md:col-span-2">Buat sesi baru</h2>
          <label className="text-xs font-bold text-slate-700">Agent
            <select value={agentId} onChange={(e) => setAgentId(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-400 bg-white p-2 text-sm" required>
              {!agents.length && <option value="">Belum ada Agent aktif</option>}
              {agents.map((a) => <option key={a.id} value={a.id}>{a.display_name}{a.has_published_skill ? "" : " (belum ada Skill terbit)"}</option>)}
            </select></label>
          <label className="text-xs font-bold text-slate-700">Karakter 3D
            <select value={assetKey} onChange={(e) => setAssetKey(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-400 bg-white p-2 text-sm" required>
              {!assets.length && <option value="">Belum ada aset agent-character</option>}
              {assets.map((a) => <option key={`${a.asset_id}:${a.asset_version}`} value={`${a.asset_id}:${a.asset_version}`}>{(a.display_name || a.asset_key || a.asset_id).replace(/^[0-9a-f]{12}_/, "")} · v{a.asset_version}</option>)}
            </select></label>
          <label className="text-xs font-bold text-slate-700">Judul<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required placeholder="Contoh: Tanya jawab dengan Nova" className="mt-1 w-full rounded-lg border border-slate-400 bg-white p-2 text-sm" /></label>
          <label className="text-xs font-bold text-slate-700">Visibilitas
            <select value={publicBlocked ? "private" : visibility} disabled={publicBlocked} onChange={(e) => setVisibility(e.target.value as "private" | "public")} className="mt-1 w-full rounded-lg border border-slate-400 bg-white p-2 text-sm disabled:opacity-60">
              <option value="private">Privat (hanya Anda)</option><option value="public">Publik</option>
            </select></label>
          {selectedAsset?.disclosure && <p className="rounded-lg border border-amber-700 bg-amber-50 p-2 text-xs text-amber-950 md:col-span-2">{selectedAsset.disclosure}</p>}
          {selectedAgent && selectedAgent.visibility !== "public" && <p className="text-xs text-slate-600 md:col-span-2">Agent privat hanya dapat dipakai di sesi privat.</p>}
          {selectedAgent && !selectedAgent.has_published_skill && <p className="text-xs text-amber-800 md:col-span-2">Agent ini belum punya Skill terbit, jadi karakter belum bisa membalas chat. Terbitkan Skill di Agent Studio.</p>}
          <button disabled={busy || !selectedAsset || !agentId || !title.trim()} className="rounded-xl border-2 border-slate-900 bg-sky-200 px-4 py-2 text-sm font-black disabled:opacity-40 md:col-span-2">{busy ? "Membuat…" : "Buat & buka ruang karakter"}</button>
        </form>
        <section className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2"><h2 className="text-sm font-black">Sesi Anda</h2>
            {mine.map(sessionCard)}{!mine.length && <p className="rounded-xl border border-dashed border-slate-400 p-3 text-xs text-slate-500">Belum ada sesi.</p>}</div>
          <div className="space-y-2"><h2 className="text-sm font-black">Sesi publik aktif</h2>
            {publicSessions.map(sessionCard)}{!publicSessions.length && <p className="rounded-xl border border-dashed border-slate-400 p-3 text-xs text-slate-500">Belum ada sesi publik yang aktif.</p>}</div>
        </section>
      </>}
    </main>
  );
}
