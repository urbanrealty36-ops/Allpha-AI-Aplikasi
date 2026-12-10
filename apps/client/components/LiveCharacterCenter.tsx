/** ENG-P24 Live AI Character native journey: same FastAPI contract as Web (/v1/live-characters). */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { NativeLiveCharacterCanvas, type NativeCharacterCaps } from "./spatial/NativeLiveCharacterLayer";

type Session = {
  id: string; title: string; visibility: "private" | "public"; status: string; state_version: number; is_host: boolean;
  character_state: { position?: [number, number, number]; rotation_y?: number; expression?: string; gesture?: string | null };
  bounds_half_extent_m: number; agent?: { display_name: string } | null;
};
type Event = { seq: number; actor_user_id: string | null; event_type: string; payload: Record<string, unknown> };
type Detail = {
  session: Session; agent: { display_name: string; disclosure?: string | null } | null; ai_disclosure: string;
  asset: { asset_url?: string | null; asset_error?: string | null; disclosure: string | null } | null;
  me: { joined: boolean }; participants: { user_id: string; display_name: string; online: boolean }[];
};
type Agent = { id: string; display_name: string; visibility: string; has_published_skill: boolean };
type Asset = { asset_id: string; asset_version: number; display_name?: string; publication_ready: boolean; disclosure: string | null };

const C = { bg: "#141B31", line: "#29314B", text: "#F7F8FF", muted: "#A5ADC3", accent: "#A5B4FC", input: "#0D1326" };
const EXPRESSIONS = ["neutral", "happy", "curious", "thinking", "surprised", "concerned"];
const GESTURES = ["wave", "nod", "point", "shrug", "bow"];

function rid(scope: string) {
  return scope + ":" + "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (t) => { const r = Math.floor(Math.random() * 16); return (t === "x" ? r : (r & 0x3) | 0x8).toString(16); });
}

function Chip({ label, onPress, active = false, disabled = false }: { label: string; onPress: () => void; active?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: active ? C.accent : C.line, backgroundColor: active ? "#27305A" : C.input, opacity: disabled ? 0.4 : 1 }}><Text style={{ color: C.text, fontWeight: "700", fontSize: 12 }}>{label}</Text></Pressable>;
}

export function LiveCharacterCenter({ apiBase, getAccessToken, userId }: { apiBase: string; getAccessToken: () => Promise<string>; userId: string }) {
  const request = useCallback(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const token = await getAccessToken();
    const response = await fetch(apiBase.replace(/\/$/, "") + "/v1/live-characters" + path, {
      method, headers: { Accept: "application/json", Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json?.error?.message || json?.detail?.message || "Operasi Live AI Character gagal.");
    return json as T;
  }, [apiBase, getAccessToken]);

  const [mine, setMine] = useState<Session[]>([]);
  const [publicItems, setPublicItems] = useState<Session[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [agentId, setAgentId] = useState("");
  const [assetIndex, setAssetIndex] = useState(0);
  const [title, setTitle] = useState("");
  const [openId, setOpenId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const createKey = useRef<string | null>(null);

  const loadLists = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [m, p, a, c] = await Promise.all([
        request<{ items: Session[] }>("/sessions?scope=mine"), request<{ items: Session[] }>("/sessions?scope=public"),
        request<{ items: Agent[] }>("/agents"), request<{ items: Asset[] }>("/assets?limit=200"),
      ]);
      setMine(m.items); setPublicItems(p.items); setAgents(a.items); setAssets(c.items);
      setAgentId((cur) => cur || a.items.find((x) => x.has_published_skill)?.id || a.items[0]?.id || "");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Data tidak dapat dimuat."); }
    finally { setLoading(false); }
  }, [request]);
  useEffect(() => { void loadLists(); }, [loadLists]);

  async function create() {
    const asset = assets[assetIndex];
    if (!asset || !agentId || !title.trim()) return;
    setBusy(true); setError("");
    createKey.current = createKey.current || rid("lc-create");
    try {
      const result = await request<{ session: Session }>("/sessions", "POST", {
        agent_id: agentId, asset_id: asset.asset_id, asset_version: asset.asset_version, title: title.trim(),
        visibility: "private", idempotency_key: createKey.current });
      createKey.current = null; setTitle(""); setOpenId(result.session.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sesi gagal dibuat."); }
    finally { setBusy(false); }
  }

  if (openId) return <LiveCharacterRoomNative sessionId={openId} request={request} userId={userId} onBack={() => { setOpenId(""); void loadLists(); }} />;

  const asset = assets[assetIndex];
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: C.accent, fontSize: 11, fontWeight: "900", letterSpacing: 2 }}>ENG-P24 · LIVE AI CHARACTER</Text>
      <Text style={{ color: C.text, fontSize: 24, fontWeight: "900" }}>Karakter AI 3D</Text>
      <Text style={{ color: C.muted, lineHeight: 19 }}>Hadirkan AI Agent sebagai karakter 3D dan mengobrol langsung di ruang spasial.</Text>
      {!!error && <Text accessibilityRole="alert" style={{ color: "#FCA5A5", backgroundColor: "#321D2B", padding: 10, borderRadius: 10 }}>{error}</Text>}
      {loading ? <ActivityIndicator /> : <>
        <View style={{ backgroundColor: C.bg, borderColor: C.line, borderWidth: 1, borderRadius: 18, padding: 14, gap: 10 }}>
          <Text style={{ color: C.text, fontWeight: "900" }}>Buat sesi (privat)</Text>
          <Text style={{ color: C.muted, fontSize: 12 }}>Agent</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{agents.map((a) => <Chip key={a.id} label={a.display_name + (a.has_published_skill ? "" : " · tanpa Skill")} active={a.id === agentId} onPress={() => setAgentId(a.id)} />)}</View>
          {!agents.length && <Text style={{ color: C.muted, fontSize: 12 }}>Belum ada Agent aktif.</Text>}
          <Text style={{ color: C.muted, fontSize: 12 }}>Karakter 3D ({assets.length ? assetIndex + 1 : 0}/{assets.length})</Text>
          <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
            <Chip label="‹" disabled={assetIndex <= 0} onPress={() => setAssetIndex((i) => Math.max(0, i - 1))} />
            <Text style={{ color: C.text, flex: 1 }} numberOfLines={1}>{asset ? (asset.display_name || asset.asset_id).replace(/^[0-9a-f]{12}_/, "") + " · v" + asset.asset_version : "—"}</Text>
            <Chip label="›" disabled={assetIndex >= assets.length - 1} onPress={() => setAssetIndex((i) => Math.min(assets.length - 1, i + 1))} />
          </View>
          {!!asset?.disclosure && <Text style={{ color: "#FDE68A", fontSize: 12 }}>{asset.disclosure}</Text>}
          <TextInput value={title} onChangeText={setTitle} placeholder="Judul sesi" placeholderTextColor="#747E9A" maxLength={120} style={{ color: C.text, backgroundColor: C.input, padding: 12, borderRadius: 10 }} />
          <Chip label={busy ? "Membuat…" : "Buat & buka ruang karakter"} disabled={busy || !asset || !agentId || !title.trim()} onPress={() => void create()} />
        </View>
        <Text style={{ color: C.text, fontWeight: "900" }}>Sesi Anda</Text>
        {mine.map((m) => <Chip key={m.id} label={m.title + " · " + m.status} onPress={() => setOpenId(m.id)} />)}
        {!mine.length && <Text style={{ color: C.muted, fontSize: 12 }}>Belum ada sesi.</Text>}
        <Text style={{ color: C.text, fontWeight: "900" }}>Sesi publik aktif</Text>
        {publicItems.map((m) => <Chip key={m.id} label={m.title + " · " + (m.agent?.display_name || "AI") + " · " + m.status} onPress={() => setOpenId(m.id)} />)}
        {!publicItems.length && <Text style={{ color: C.muted, fontSize: 12 }}>Belum ada sesi publik.</Text>}
      </>}
    </View>
  );
}

function LiveCharacterRoomNative({ sessionId, request, userId, onBack }: {
  sessionId: string; userId: string; onBack: () => void;
  request: <T>(path: string, method?: string, body?: unknown) => Promise<T>;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [chat, setChat] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [sceneError, setSceneError] = useState("");
  const [caps, setCaps] = useState<NativeCharacterCaps | null>(null);
  const [gestureNonce, setGestureNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const cursor = useRef(0);
  const lastGesture = useRef(0);
  const pendingChat = useRef<string | null>(null);
  const path = "/sessions/" + encodeURIComponent(sessionId);

  const loadDetail = useCallback(async () => { const d = await request<Detail>(path); setDetail(d); setSession(d.session); return d; }, [request, path]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const d = await loadDetail();
        if (!d.me.joined && !["ended", "failed"].includes(d.session.status)) { await request(path + "/join", "POST"); await loadDetail(); }
        const h = await request<{ items: Event[] }>(path + "/events?after_seq=0&limit=500");
        if (!active) return;
        setEvents(h.items); cursor.current = h.items.length ? h.items[h.items.length - 1].seq : 0; lastGesture.current = cursor.current;
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : "Sesi tidak dapat dibuka."); }
    })();
    return () => { active = false; void request(path + "/leave", "POST").catch(() => undefined); };
  }, [loadDetail, request, path]);

  useEffect(() => {
    if (!detail) return;
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await request<{ items: Event[]; session: Session }>(path + "/events?after_seq=" + cursor.current);
        if (stopped) return;
        setSession(r.session);
        if (r.items.length) {
          cursor.current = r.items[r.items.length - 1].seq;
          setEvents((prev) => [...prev, ...r.items.filter((e) => !prev.some((p) => p.seq === e.seq))].slice(-300));
          const g = [...r.items].reverse().find((e) => (e.event_type === "character.reply" || e.event_type === "character.intent") && e.seq > lastGesture.current);
          if (g) { lastGesture.current = g.seq; setGestureNonce((n) => n + 1); }
        }
      } catch { /* retried on next tick */ }
      if (!stopped) timer = setTimeout(tick, 1500);
    };
    timer = setTimeout(tick, 1500);
    const beat = setInterval(() => { void request(path + "/heartbeat", "POST", {}).catch(() => undefined); }, 15000);
    return () => { stopped = true; clearTimeout(timer); clearInterval(beat); };
  }, [detail, request, path]);

  const act = async (fn: () => Promise<{ session?: Session }>) => {
    setBusy(true); setNotice("");
    try { const r = await fn(); if (r.session) setSession(r.session); }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : "Aksi gagal."); }
    finally { setBusy(false); }
  };

  async function send() {
    const body = chat.trim(); if (!body) return;
    pendingChat.current = pendingChat.current || rid("chat");
    await act(async () => {
      const r = await request<{ character_reply?: { status: string; error_code?: string } }>(path + "/chat", "POST", { body, client_event_id: pendingChat.current });
      pendingChat.current = null; setChat("");
      const st = r.character_reply?.status;
      if (st === "character_not_live") setNotice("Karakter membalas setelah host memulai Live.");
      else if (st === "unavailable") setNotice(r.character_reply?.error_code === "PUBLIC_AGENT_CONSUMER_GRANT_REQUIRED" ? "Pemilik Agent belum memberi akses obrolan untuk Anda." : "Agent, Skill terbit, atau Model Router belum siap.");
      else if (st === "failed" || st === "pending_reconciliation") setNotice("Balasan belum terkonfirmasi. Coba lagi.");
      return {};
    });
  }

  const lastReply = useMemo(() => [...events].reverse().find((e) => e.event_type === "character.reply"), [events]);
  if (error) return <View style={{ gap: 8 }}><Text style={{ color: "#FCA5A5" }}>{error}</Text><Chip label="Kembali" onPress={onBack} /></View>;
  if (!detail || !session) return <ActivityIndicator />;
  const live = session.status === "live";
  const closed = ["ended", "failed"].includes(session.status);
  const host = session.is_host;

  return (
    <View style={{ gap: 10 }}>
      <Chip label="← Daftar sesi" onPress={onBack} />
      <Text style={{ color: C.text, fontSize: 20, fontWeight: "900" }}>{session.title}</Text>
      <Text style={{ color: C.muted, fontSize: 12 }}>{detail.agent?.display_name || "AI Agent"} · {live ? "● LIVE" : session.status} · {detail.participants.filter((p) => p.online).length} hadir</Text>
      <Text style={{ color: "#C4B5FD", fontSize: 12 }}>🤖 {detail.ai_disclosure}</Text>
      {!!detail.asset?.disclosure && <Text style={{ color: "#FDE68A", fontSize: 12 }}>{detail.asset.disclosure}</Text>}
      {!!notice && <Text style={{ color: "#93C5FD", fontSize: 12 }}>{notice}</Text>}
      <View style={{ height: 340, borderRadius: 16, overflow: "hidden", borderWidth: 1, borderColor: C.line, backgroundColor: "#EEF1F5" }}>
        {detail.asset?.asset_url && !sceneError ? <NativeLiveCharacterCanvas assetUrl={detail.asset.asset_url} state={session.character_state || {}} gestureNonce={gestureNonce}
          extent={Number(session.bounds_half_extent_m) || 8} canMove={host && live}
          onFloorPress={(x, z) => void act(() => request(path + "/character/move", "POST", { target: [Number(x.toFixed(2)), Number(z.toFixed(2))], client_event_id: rid("move") }))}
          onLoaded={() => undefined} onCaps={setCaps} onError={(e) => setSceneError(e.message || "Renderer gagal.")} />
          : <View style={{ padding: 12, gap: 6 }}><Text style={{ color: "#111827", fontWeight: "800" }}>Karakter 3D tidak dapat ditampilkan.</Text><Text style={{ color: "#4B5563", fontSize: 12 }}>{sceneError || "URL aset belum tersedia (" + (detail.asset?.asset_error || "unknown") + "). Chat tetap aktif."}</Text>
            <Chip label="Coba lagi" onPress={() => { setSceneError(""); void loadDetail().catch(() => undefined); }} /></View>}
      </View>
      {!!lastReply && <Text style={{ color: C.text, backgroundColor: "#27305A", padding: 10, borderRadius: 12 }}>🤖 {String(lastReply.payload.speak || "")}</Text>}
      {!!caps && <Text style={{ color: C.muted, fontSize: 11 }}>{caps.clips.length ? "Animasi aset: " + caps.clips.slice(0, 3).join(", ") : "Aset tanpa klip animasi"}{caps.fallback ? " · gerak fallback prosedural" : ""} · lip-sync tidak tersedia</Text>}
      {host && !closed && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {!live && <Chip label={session.status === "paused" ? "Lanjutkan" : "Mulai Live"} disabled={busy} onPress={() => void act(() => request(path + "/transition", "POST", { next_status: "live", expected_state_version: session.state_version }))} />}
        {live && <Chip label="Jeda" disabled={busy} onPress={() => void act(() => request(path + "/transition", "POST", { next_status: "paused", expected_state_version: session.state_version }))} />}
        <Chip label="Akhiri" disabled={busy} onPress={() => void act(() => request(path + "/transition", "POST", { next_status: "ended", expected_state_version: session.state_version }))} />
      </View>}
      {host && live && <>
        <Text style={{ color: C.muted, fontSize: 11 }}>Ketuk lantai untuk memindahkan karakter.</Text>
        <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>{EXPRESSIONS.map((x) => <Chip key={x} label={x} active={session.character_state?.expression === x} disabled={busy} onPress={() => void act(() => request(path + "/character/intent", "POST", { expression: x, client_event_id: rid("intent") }))} />)}</ScrollView>
        <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>{GESTURES.map((g) => <Chip key={g} label={g} disabled={busy} onPress={() => void act(() => request(path + "/character/intent", "POST", { gesture: g, client_event_id: rid("intent") }))} />)}</ScrollView>
      </>}
      <View style={{ backgroundColor: C.bg, borderColor: C.line, borderWidth: 1, borderRadius: 16, padding: 10, gap: 6 }}>
        {events.filter((e) => e.event_type === "chat.message" || e.event_type === "character.reply" || e.event_type === "character.reply_failed").slice(-30).map((e) =>
          <Text key={e.seq} style={{ color: e.event_type === "character.reply" ? "#C4B5FD" : e.event_type === "character.reply_failed" ? "#FCD34D" : C.text, fontSize: 13 }}>
            {e.event_type === "character.reply" ? "🤖 " + String(e.payload.speak || "") : e.event_type === "character.reply_failed" ? "Karakter belum dapat membalas (" + String(e.payload.error_code || "") + ")" : (e.actor_user_id === userId ? "Anda: " : (detail.participants.find((p) => p.user_id === e.actor_user_id)?.display_name || "Peserta") + ": ") + String(e.payload.body || "")}
          </Text>)}
        <View style={{ flexDirection: "row", gap: 6 }}>
          <TextInput value={chat} onChangeText={setChat} editable={!closed} placeholder={closed ? "Sesi berakhir" : "Tulis pesan ke karakter…"} placeholderTextColor="#747E9A" maxLength={1000} style={{ flex: 1, color: C.text, backgroundColor: C.input, padding: 10, borderRadius: 10 }} />
          <Chip label="Kirim" disabled={busy || closed || !chat.trim()} onPress={() => void send()} />
        </View>
      </View>
    </View>
  );
}
