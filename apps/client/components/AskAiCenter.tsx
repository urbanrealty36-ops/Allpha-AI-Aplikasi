import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

type ChatAgent = { id: string; handle: string; display_name: string; description: string; access: "owner" | "published" };
type ChatMessage = { id: string; role: "human" | "agent" | "system_notice"; content: string; status: string; speaker_agent_id?: string | null; created_at: string };
type ChatStatus = {
  model: { ready: boolean; reason_code: string | null };
  quota: { daily_limit: number; used_today: number; remaining_today: number };
  credits: { available_credits: number; reserved_credits: number } | null;
};
type Usage = { totals: { requests: number; usage_units: number; cost_microunits: number }; cost_unit: string | null };
type Draft = { handle: string; display_name: string; description: string; persona: Record<string, unknown>; boundaries: Record<string, unknown>; disclosure: string; suggestions?: { tool_keys?: string[] } };
type Props = { apiBase: string; getAccessToken: () => Promise<string>; onAgentCreated?: () => void };

const randomKey = () => "m-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);

export function AskAiCenter({ apiBase, getAccessToken, onAgentCreated }: Props) {
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [agentId, setAgentId] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [input, setInput] = useState("");
  const [instruction, setInstruction] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const token = await getAccessToken();
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + token); headers.set("Accept", "application/json");
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(apiBase + path, { ...init, headers, cache: "no-store" });
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Permintaan Ask AI gagal (" + response.status + ").");
    return body;
  }, [apiBase, getAccessToken]);

  const refreshStatus = useCallback(async () => {
    const [statusBody, usageBody] = await Promise.all([request("/v1/agent-runtime/chat/status"), request("/v1/me/ai-usage?days=30")]);
    setStatus(statusBody as ChatStatus); setUsage(usageBody as Usage);
  }, [request]);

  const loadAgents = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const body = await request("/v1/agent-runtime/chat/agents") as { items?: ChatAgent[] };
      const list = body.items || [];
      setAgents(list);
      setAgentId(current => current && list.some(item => item.id === current) ? current : (list.find(item => item.access === "owner") || list[0])?.id || "");
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Agent tidak dapat dimuat.");
    } finally { setLoading(false); }
  }, [request, refreshStatus]);

  useEffect(() => { void loadAgents(); }, [loadAgents]);

  useEffect(() => {
    if (!agentId) return;
    let active = true;
    setConversationId(null); setMessages([]);
    void (async () => {
      try {
        const body = await request("/v1/agent-runtime/conversations?limit=50") as { items?: Array<{ id: string; agent_id: string; status: string }> };
        const latest = (body.items || []).find(item => item.agent_id === agentId && item.status === "active");
        if (!latest || !active) return;
        const history = await request("/v1/agent-runtime/conversations/" + latest.id + "/messages") as { items?: ChatMessage[] };
        if (!active) return;
        setConversationId(latest.id); setMessages(history.items || []);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Riwayat percakapan gagal dimuat.");
      }
    })();
    return () => { active = false; };
  }, [agentId, request]);

  const agent = agents.find(item => item.id === agentId);
  const names = new Map(agents.map(item => [item.id, item.display_name]));

  const send = async () => {
    const text = input.trim();
    if (!text || !agent || busy) return;
    setBusy(true); setError("");
    try {
      let id = conversationId;
      if (!id) {
        const created = await request("/v1/agent-runtime/conversations", { method: "POST", body: JSON.stringify({ agent_id: agent.id, title: "Tanya " + agent.display_name }) }) as { conversation: { id: string } };
        id = created.conversation.id; setConversationId(id);
      }
      const mention = /^@([a-z0-9_]{3,30})\s+([\s\S]+)$/.exec(text);
      const target = mention ? agents.find(item => item.handle === mention[1] && item.id !== agent.id) : undefined;
      const body = target
        ? await request("/v1/agent-runtime/conversations/" + id + "/consult", { method: "POST", body: JSON.stringify({ target_agent_id: target.id, question: mention![2], idempotency_key: randomKey() }) })
        : await request("/v1/agent-runtime/conversations/" + id + "/messages", { method: "POST", body: JSON.stringify({ content: text, idempotency_key: randomKey() }) });
      const result = body as { message: ChatMessage; reply: ChatMessage | null };
      setMessages(current => [...current, { ...result.message, status: "completed" }, ...(result.reply ? [result.reply] : [])]);
      setInput("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pesan gagal dikirim.");
    } finally {
      setBusy(false); void refreshStatus().catch(() => undefined);
    }
  };

  const generateDraft = async () => {
    if (instruction.trim().length < 10) { setError("Tulis instruksi minimal 10 karakter."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const body = await request("/v1/agent-builder/drafts", { method: "POST", body: JSON.stringify({ instruction: instruction.trim(), idempotency_key: randomKey() }) }) as { draft: Draft };
      setDraft(body.draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Draft Agent gagal dibuat.");
    } finally { setBusy(false); }
  };

  const createFromDraft = async () => {
    if (!draft) return;
    setBusy(true); setError("");
    try {
      await request("/v1/agents", { method: "POST", body: JSON.stringify({ handle: draft.handle, display_name: draft.display_name, description: draft.description, persona: draft.persona, boundaries: draft.boundaries, disclosure: draft.disclosure, visibility: "private" }) });
      setNotice("Agent @" + draft.handle + " dibuat (privat). Atur Skill dan capability di Agent Studio.");
      setDraft(null); setInstruction("");
      onAgentCreated?.();
      await loadAgents();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Agent gagal dibuat.");
    } finally { setBusy(false); }
  };

  if (loading) return <View style={st.card}><ActivityIndicator color="#A78BFA"/><Text style={st.muted}>Memuat Ask AI…</Text></View>;
  const blocked = status && !status.model.ready ? "Model AI belum siap di server (" + (status.model.reason_code || "unknown") + "). Tidak ada kredit yang dipotong." : "";

  return <View style={{ gap: 12 }}>
    <View style={st.card}>
      <Text style={st.kicker}>ASK AI · AGENT RUNTIME</Text>
      <Text style={st.title}>Tanya AI Agent</Text>
      {status && <Text style={st.muted}>Kuota hari ini {status.quota.remaining_today}/{status.quota.daily_limit} · AI Credits {status.credits ? status.credits.available_credits : "–"}{usage ? " · 30 hari: " + usage.totals.requests + " permintaan" : ""}</Text>}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
        {agents.map(item => <Pressable key={item.id} accessibilityRole="button" onPress={() => setAgentId(item.id)} style={[st.chip, item.id === agentId && st.chipActive]}><Text style={st.chipText}>{item.display_name}{item.access === "published" ? " · publik" : ""}</Text></Pressable>)}
      </ScrollView>
      {agents.length === 0 && <Text style={st.muted}>Belum ada Agent. Buat dari instruksi di bawah.</Text>}
      {blocked ? <Text style={st.warning}>{blocked}</Text> : null}
      {error ? <Text style={st.error}>{error}</Text> : null}
      {notice ? <Text style={st.success}>{notice}</Text> : null}
    </View>
    {agent && <View style={st.card}>
      {messages.length === 0 && <Text style={st.muted}>Mulai percakapan dengan {agent.display_name}. Ketik @handle untuk mengajak Agent lain berkolaborasi.</Text>}
      {messages.filter(item => item.status === "completed").map(item => <View key={item.id} style={[st.bubble, item.role === "human" ? st.human : st.agent]}>
        <Text style={st.sender}>{item.role === "human" ? "Anda" : names.get(item.speaker_agent_id || "") || "AI Agent"}</Text>
        <Text style={st.body}>{item.content}</Text>
      </View>)}
      <TextInput value={input} onChangeText={setInput} placeholder="Tulis pertanyaan…" placeholderTextColor="#64748B" multiline style={st.input} editable={!busy && !blocked} accessibilityLabel="Pertanyaan untuk AI Agent"/>
      <Pressable accessibilityRole="button" onPress={() => void send()} disabled={busy || !input.trim() || Boolean(blocked)} style={[st.button, (busy || !input.trim() || blocked) && st.disabled]}><Text style={st.buttonText}>{busy ? "Mengirim…" : "Kirim"}</Text></Pressable>
    </View>}
    <View style={st.card}>
      <Text style={st.kicker}>AGENT BUILDER</Text>
      <Text style={st.title}>Buat Agent dari instruksi</Text>
      <TextInput value={instruction} onChangeText={setInstruction} placeholder="Contoh: Agent yang membantu menyusun jadwal belajar." placeholderTextColor="#64748B" multiline style={st.input} accessibilityLabel="Instruksi Agent Builder"/>
      <Pressable accessibilityRole="button" onPress={() => void generateDraft()} disabled={busy} style={[st.button, busy && st.disabled]}><Text style={st.buttonText}>Susun draft dengan AI</Text></Pressable>
      {draft && <View style={{ marginTop: 10, gap: 4 }}>
        <Text style={st.body}>{draft.display_name} (@{draft.handle})</Text>
        <Text style={st.muted}>{draft.description}</Text>
        <Text style={st.muted}>Instruksi: {String(draft.persona.instructions || "").slice(0, 400)}</Text>
        {draft.suggestions?.tool_keys?.length ? <Text style={st.muted}>Tool disarankan (perlu persetujuan): {draft.suggestions.tool_keys.join(", ")}</Text> : null}
        <Pressable accessibilityRole="button" onPress={() => void createFromDraft()} disabled={busy} style={[st.button, busy && st.disabled]}><Text style={st.buttonText}>Simpan sebagai Agent privat</Text></Pressable>
      </View>}
    </View>
  </View>;
}

const st = StyleSheet.create({
  card: { backgroundColor: "#111827", borderColor: "#1F2937", borderWidth: 1, borderRadius: 18, padding: 14, gap: 6 },
  kicker: { color: "#A78BFA", fontSize: 11, fontWeight: "800", letterSpacing: 1 },
  title: { color: "#F8FAFC", fontSize: 18, fontWeight: "800" },
  muted: { color: "#94A3B8", fontSize: 13 },
  warning: { color: "#FBBF24", fontSize: 13 },
  error: { color: "#F87171", fontSize: 13 },
  success: { color: "#34D399", fontSize: 13 },
  chip: { borderWidth: 1, borderColor: "#334155", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginRight: 8 },
  chipActive: { backgroundColor: "#4C1D95", borderColor: "#A78BFA" },
  chipText: { color: "#E2E8F0", fontWeight: "700", fontSize: 12 },
  bubble: { borderRadius: 14, padding: 10, maxWidth: "92%" },
  human: { alignSelf: "flex-end", backgroundColor: "#1E3A8A" },
  agent: { alignSelf: "flex-start", backgroundColor: "#1F2937" },
  sender: { color: "#A5B4FC", fontSize: 11, fontWeight: "800" },
  body: { color: "#F1F5F9", fontSize: 14 },
  input: { minHeight: 64, borderWidth: 1, borderColor: "#334155", borderRadius: 12, color: "#F8FAFC", padding: 10, textAlignVertical: "top" },
  button: { backgroundColor: "#7C3AED", borderRadius: 12, paddingVertical: 10, alignItems: "center" },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#FFFFFF", fontWeight: "800" },
});
