"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import { getBrowserSupabase } from "../../lib/supabase";
import AskAiView from "../../components/reference-ui/AskAiView";
import type { HumanProfile } from "../../lib/reference-store";

type MeResponse = { user?: { id: string; email?: string }; profile?: { username?: string | null; display_name?: string; avatar_url?: string | null; bio?: string } | null };
type ChatAgent = { id: string; handle: string; display_name: string; description: string; access: "owner" | "published" };
type ChatMessage = { id: string; role: "human" | "agent" | "system_notice"; content: string; status: string; speaker_agent_id?: string | null; created_at: string };
type ChatStatus = {
  model: { ready: boolean; reason_code: string | null };
  quota: { daily_limit: number; used_today: number; remaining_today: number; resets_at: string };
  credits: { available_credits: number; reserved_credits: number } | null;
};
type ViewMessage = { sender: string; text: string; isAi: boolean; timestamp: string };

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");
const REASONS: Record<string, string> = {
  TEXT_GENERATION_ROUTER_UNAVAILABLE: "Model Router belum dikonfigurasi di server.",
  MODEL_POLICY_NOT_APPROVED: "Kebijakan model belum disetujui.",
  MODEL_PROVIDER_UNAVAILABLE: "Provider model belum tersedia.",
  AI_CREDITS_UNAVAILABLE: "AI Credits belum tersedia.",
  CREDIT_LEDGER_NOT_CONFIGURED: "Ledger AI Credits belum dikonfigurasi.",
  USAGE_METERING_UNAVAILABLE: "Pencatatan penggunaan belum tersedia.",
};

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    return body?.error?.message || body?.detail?.message || "Permintaan AI belum dapat diproses.";
  } catch {
    return `Layanan AI merespons HTTP ${response.status}.`;
  }
}

const time = (value?: string) => new Date(value || Date.now()).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

export default function AskAiPage() {
  const supabase = useMemo(() => getBrowserSupabase(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<HumanProfile | null>(null);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [agentId, setAgentId] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [history, setHistory] = useState<ViewMessage[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const authHeaders = useCallback((json = false): Record<string, string> => {
    const headers: Record<string, string> = { Authorization: "Bearer " + (session?.access_token || ""), Accept: "application/json" };
    if (json) headers["Content-Type"] = "application/json";
    return headers;
  }, [session]);

  const refreshStatus = useCallback(async () => {
    if (!session) return;
    const response = await fetch(apiBase + "/v1/agent-runtime/chat/status", { headers: authHeaders(), cache: "no-store" });
    if (response.ok) setStatus(await response.json() as ChatStatus);
  }, [session, authHeaders]);

  useEffect(() => {
    if (!supabase) { setError("Konfigurasi autentikasi belum tersedia."); setLoading(false); return; }
    let active = true;
    const load = async (current: Session | null) => {
      setSession(current); setUser(null); setAgents([]); setError("");
      if (!current) { setLoading(false); return; }
      setLoading(true);
      const headers = { Authorization: "Bearer " + current.access_token, Accept: "application/json" };
      try {
        const [meResponse, agentResponse, statusResponse] = await Promise.all([
          fetch(apiBase + "/v1/me", { headers, cache: "no-store" }),
          fetch(apiBase + "/v1/agent-runtime/chat/agents", { headers, cache: "no-store" }),
          fetch(apiBase + "/v1/agent-runtime/chat/status", { headers, cache: "no-store" }),
        ]);
        if (!meResponse.ok) throw new Error(await readError(meResponse));
        if (!agentResponse.ok) throw new Error(await readError(agentResponse));
        const me = await meResponse.json() as MeResponse;
        const list = (await agentResponse.json() as { items?: ChatAgent[] }).items || [];
        if (!me.user) throw new Error("Identitas Human kanonis tidak tersedia.");
        if (!active) return;
        const name = me.profile?.display_name?.trim() || me.user.email || "Pengguna";
        setUser({ id: me.user.id, name, username: me.profile?.username || me.user.email || "", avatar: me.profile?.avatar_url || "/icon.svg", bio: me.profile?.bio || "", followers: 0, following: 0, postsCount: 0, badge: "Human" });
        setAgents(list);
        const requested = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("agent") : null;
        setAgentId((list.find(item => item.id === requested) || list.find(item => item.access === "owner") || list[0])?.id || "");
        if (statusResponse.ok) setStatus(await statusResponse.json() as ChatStatus);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Agent tidak dapat dimuat.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void supabase.auth.getSession().then(({ data }) => load(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => { void load(next); });
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, [supabase]);

  // Resume the latest conversation with the selected Agent, if any.
  useEffect(() => {
    if (!session || !agentId) return;
    let active = true;
    setConversationId(null); setHistory([]);
    void (async () => {
      const response = await fetch(apiBase + "/v1/agent-runtime/conversations?limit=50", { headers: authHeaders(), cache: "no-store" });
      if (!response.ok || !active) return;
      const items = ((await response.json()) as { items?: Array<{ id: string; agent_id: string; status: string }> }).items || [];
      const latest = items.find(item => item.agent_id === agentId && item.status === "active");
      if (!latest) return;
      const messagesResponse = await fetch(apiBase + `/v1/agent-runtime/conversations/${latest.id}/messages`, { headers: authHeaders(), cache: "no-store" });
      if (!messagesResponse.ok || !active) return;
      const rows = ((await messagesResponse.json()) as { items?: ChatMessage[] }).items || [];
      const names = new Map(agents.map(item => [item.id, item.display_name]));
      setConversationId(latest.id);
      setHistoryVersion(value => value + 1);
      setHistory(rows.filter(row => row.status === "completed").map(row => ({
        sender: row.role === "human" ? (user?.name || "Saya") : (names.get(row.speaker_agent_id || "") || "AI Agent"),
        text: row.content, isAi: row.role !== "human", timestamp: time(row.created_at),
      })));
    })();
    return () => { active = false; };
  }, [session, agentId, agents, user, authHeaders]);

  const agent = agents.find(item => item.id === agentId) || null;

  const ensureConversation = useCallback(async (): Promise<string> => {
    if (conversationId) return conversationId;
    const response = await fetch(apiBase + "/v1/agent-runtime/conversations", {
      method: "POST", headers: authHeaders(true), cache: "no-store",
      body: JSON.stringify({ agent_id: agentId, title: "Tanya " + (agent?.display_name || "AI Agent") }),
    });
    if (!response.ok) throw new Error(await readError(response));
    const created = await response.json() as { conversation: { id: string } };
    setConversationId(created.conversation.id);
    return created.conversation.id;
  }, [conversationId, agentId, agent, authHeaders]);

  const submitQuery = useCallback(async (prompt: string) => {
    if (!session || !agent) throw new Error("Pilih AI Agent terlebih dahulu.");
    const id = await ensureConversation();
    // "@handle pertanyaan" asks another permitted Agent to collaborate in this conversation.
    const mention = /^@([a-z0-9_]{3,30})\s+([\s\S]+)$/.exec(prompt.trim());
    const target = mention ? agents.find(item => item.handle === mention[1] && item.id !== agent.id) : undefined;
    const idempotencyKey = crypto.randomUUID();
    const response = target
      ? await fetch(apiBase + `/v1/agent-runtime/conversations/${id}/consult`, {
        method: "POST", headers: authHeaders(true), cache: "no-store",
        body: JSON.stringify({ target_agent_id: target.id, question: mention![2], idempotency_key: idempotencyKey }),
      })
      : await fetch(apiBase + `/v1/agent-runtime/conversations/${id}/messages`, {
        method: "POST", headers: authHeaders(true), cache: "no-store",
        body: JSON.stringify({ content: prompt, idempotency_key: idempotencyKey }),
      });
    void refreshStatus();
    if (!response.ok) throw new Error(await readError(response));
    const body = await response.json() as { reply?: { id: string; content: string } | null };
    if (!body.reply) throw new Error("Agent belum mengirim jawaban yang terkonfirmasi.");
    return { text: body.reply.content, jobId: body.reply.id, conversationId: id, sender: target?.display_name };
  }, [session, agent, agents, ensureConversation, authHeaders, refreshStatus]);

  if (!session) return <main className="mx-auto max-w-xl p-6"><h1 className="text-xl font-bold">Tanya AI Agent</h1><p className="mt-3 text-sm text-slate-600">Masuk ke Allpha untuk memuat identitas dan AI Agent kanonis.</p><Link className="mt-4 inline-flex rounded-xl bg-blue-600 px-4 py-2 text-white" href="/login">Masuk</Link></main>;
  if (loading || !user) return <main className="mx-auto max-w-xl p-6 text-sm text-slate-600" role="status">{error || "Memuat identitas dan AI Agent Allpha…"}</main>;

  const modelReason = status && !status.model.ready ? (REASONS[status.model.reason_code || ""] || "Model AI belum siap.") : "";
  const unavailable = error || (!agent ? "Belum ada AI Agent yang bisa diajak bicara. Buat Agent di menu Agents." : modelReason ? modelReason + " Tidak ada kredit yang dipotong." : status && status.quota.remaining_today <= 0 ? "Kuota harian Ask AI sudah habis." : "");

  return <>
    <section className="mx-auto max-w-xl space-y-2 px-4 pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="ask-ai-agent" className="font-bold text-slate-700">Agent</label>
        <select id="ask-ai-agent" value={agentId} onChange={event => setAgentId(event.target.value)} className="min-w-0 flex-1 rounded-xl border-2 border-slate-900 bg-white px-2 py-1 font-semibold">
          {agents.map(item => <option key={item.id} value={item.id}>{item.display_name} (@{item.handle}){item.access === "published" ? " · publik" : ""}</option>)}
        </select>
        <Link href="/agents?create=instruction" className="rounded-xl border-2 border-slate-900 bg-purple-200 px-2 py-1 font-black">+ Buat Agent</Link>
      </div>
      {status && <p className="text-slate-600" aria-live="polite">
        Kuota hari ini: <strong>{status.quota.remaining_today}</strong>/{status.quota.daily_limit} pesan
        {status.credits ? <> · AI Credits: <strong>{status.credits.available_credits.toLocaleString("id-ID")}</strong></> : null}
        {" · "}<Link className="underline" href="/account/ai-usage">Lihat penggunaan</Link>
      </p>}
      {agents.length > 1 && <p className="text-slate-500">Tip: ketik <code>@handle pertanyaan</code> untuk meminta Agent lain berkolaborasi di percakapan ini.</p>}
      {unavailable && <p role="status" className="text-amber-800">{unavailable}</p>}
    </section>
    <AskAiView
      key={(agentId || "none") + ":" + historyVersion}
      onBack={() => { window.location.assign("/feed"); }}
      agentName={agent?.display_name || "AI Agent"}
      humanOwner={agent?.access === "owner" ? user.name : "Pemilik Agent publik"}
      specialty={agent?.description?.slice(0, 40) || "AI Agent Allpha"}
      currentUser={user}
      onSubmitQuery={agent && !modelReason ? submitQuery : undefined}
      availabilityMessage={unavailable}
      initialMessages={history}
    />
  </>;
}
