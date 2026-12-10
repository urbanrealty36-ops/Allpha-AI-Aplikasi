import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, ScrollView, Text, TextInput, View } from "react-native";
import type { Session } from "@supabase/supabase-js";

type Role = "host" | "cohost" | "speaker" | "guest" | "viewer" | "moderator";
type Profile = { id: string; username?: string | null; display_name?: string | null } | null;
type LiveSession = {
  id: string; host_user_id: string; title: string; description: string; template: string;
  visibility: "public" | "followers" | "private"; status: string; version: number; media_state: string;
  chat_enabled: boolean; chat_slow_mode_seconds: number; reactions_enabled: boolean;
  stage_state?: { slide_number?: number }; scheduled_at?: string | null; online_count?: number; host?: Profile;
  media_plane?: { status: string; publish_subscribe_tokens_available: boolean };
};
type Participant = {
  id: string; user_id: string; participant_role: Role; status: string; hand_raised?: boolean;
  chat_muted_until?: string | null; media_publish_revoked?: boolean; online?: boolean; profile?: Profile;
};
type StageEvent = { id: string; event_seq: number; actor_user_id: string | null; event_type: string; payload: Record<string, unknown> };
type ChatMessage = { id: string; message_seq: number; author_user_id: string; body: string; created_at: string; author?: Profile };
type Invitation = { id: string; session_id: string; participant_role: Role; session: { id: string; title: string; status: string } };
type Sync = {
  session: LiveSession; my_role: Role | null; my_participant: Participant | null; participants: Participant[];
  online_count: number; events: StageEvent[]; chat: ChatMessage[]; hidden_chat_message_ids: string[];
  reactions: Record<string, number>; next_event_seq: number; next_chat_seq: number;
};

const ACTIVE = ["planned", "preparing", "live", "paused", "reconnecting"];
const STATUS: Record<string, string> = {
  planned: "Terjadwal", preparing: "Lobby", live: "LIVE", paused: "Dijeda", reconnecting: "Menyambungkan ulang",
  ended: "Selesai", cancelled: "Dibatalkan", failed: "Gagal", moderation_stopped: "Dihentikan moderator",
};
const ROLE: Record<Role, string> = { host: "Host", cohost: "Co-host", speaker: "Pembicara", guest: "Tamu", viewer: "Penonton", moderator: "Moderator" };
const REACTIONS = { like: "👍", clap: "👏", heart: "❤️", laugh: "😂", wow: "😮" } as const;
const card = { backgroundColor: "#141B31", borderColor: "#29314B", borderWidth: 1, borderRadius: 18, padding: 14, gap: 10 } as const;
const input = { color: "#F7F8FF", backgroundColor: "#0D1326", padding: 12, borderRadius: 10 } as const;
const chip = (on: boolean) => ({ color: on ? "#11162B" : "#E1E6F8", backgroundColor: on ? "#A5B4FC" : "#29314B", padding: 9, borderRadius: 9, overflow: "hidden" as const, fontWeight: "800" as const });
const primary = { color: "#11162B", backgroundColor: "#A5B4FC", padding: 12, borderRadius: 10, textAlign: "center" as const, fontWeight: "900" as const };
const outline = { color: "#E1E6F8", borderColor: "#3A4566", borderWidth: 1, padding: 10, borderRadius: 10, textAlign: "center" as const, fontWeight: "800" as const };

function uuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, token => {
    const random = Math.floor(Math.random() * 16);
    return (token === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}
const nameOf = (profile: Profile | undefined, id: string) => profile?.display_name || profile?.username || `Pengguna ${id.slice(0, 6)}`;

/**
 * Native Live Stage: same FastAPI /v1/live contract as Web. A sync loop (heartbeat + event/chat
 * deltas) keeps presence and chat live and recovers with backoff after network loss.
 * Audio/video (LiveKit) runs on Web; the native build does not bundle the LiveKit RN SDK yet.
 */
export function LiveControlCenter({ session, apiBase }: { session: Session; apiBase: string }) {
  const me = session.user.id;
  const [mine, setMine] = useState<LiveSession[]>([]);
  const [discover, setDiscover] = useState<LiveSession[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sync, setSync] = useState<Sync | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<StageEvent[]>([]);
  const [connection, setConnection] = useState<"idle" | "connected" | "reconnecting" | "denied">("idle");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "followers" | "private">("public");
  const [message, setMessage] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(new Map<string, string>());
  const cursors = useRef({ event: 0, chat: 0 });
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeId = useRef<string | null>(null);

  const keyFor = (scope: string) => {
    const current = pending.current.get(scope);
    if (current) return current;
    const created = uuid();
    pending.current.set(scope, created);
    return created;
  };

  const request = useCallback(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const response = await fetch(apiBase.replace(/\/$/, "") + path, {
      method, headers: { Accept: "application/json", Authorization: "Bearer " + session.access_token,
        ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const failure = new Error(payload?.error?.message || payload?.detail?.message || "Operasi Live belum dapat dikonfirmasi.") as Error & { status?: number };
      failure.status = response.status;
      throw failure;
    }
    return payload as T;
  }, [apiBase, session.access_token]);

  const loadLists = useCallback(async () => {
    setLoading(true);
    try {
      const [own, pub, inv] = await Promise.all([
        request<{ items: LiveSession[] }>("/v1/live/sessions"),
        request<{ items: LiveSession[] }>("/v1/live/discover"),
        request<{ items: Invitation[] }>("/v1/live/invitations"),
      ]);
      setMine(own.items || []); setDiscover(pub.items || []); setInvitations(inv.items || []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Daftar Live tidak dapat dimuat."); }
    finally { setLoading(false); }
  }, [request]);

  useEffect(() => { void loadLists(); }, [loadLists]);

  const tick = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    try {
      const delta = await request<Sync>(`/v1/live/sessions/${id}/sync`, "POST", {
        after_event_seq: cursors.current.event, after_chat_seq: cursors.current.chat,
      });
      if (activeId.current !== id) return;
      failures.current = 0;
      cursors.current = { event: delta.next_event_seq, chat: delta.next_chat_seq };
      const hidden = new Set(delta.hidden_chat_message_ids || []);
      setSync(delta);
      setChat(current => [...current, ...delta.chat].filter(item => !hidden.has(item.id)).slice(-200));
      setEvents(current => [...current, ...delta.events].slice(-100));
      setConnection("connected");
      timer.current = setTimeout(() => void tick(), 2500);
    } catch (cause) {
      if (activeId.current !== id) return;
      if ((cause as { status?: number }).status === 403 || (cause as { status?: number }).status === 404) {
        setConnection("denied");
        setError(cause instanceof Error ? cause.message : "Anda tidak memiliki akses ke sesi ini.");
        return;
      }
      failures.current += 1;
      setConnection("reconnecting");
      timer.current = setTimeout(() => void tick(), Math.min(20000, 2500 * 2 ** failures.current));
    }
  }, [request]);

  const restart = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    failures.current = 0;
    void tick();
  }, [tick]);

  useEffect(() => {
    activeId.current = selectedId;
    cursors.current = { event: 0, chat: 0 };
    setSync(null); setChat([]); setEvents([]);
    setConnection(selectedId ? "reconnecting" : "idle");
    if (timer.current) clearTimeout(timer.current);
    if (selectedId) void tick();
    const sub = AppState.addEventListener("change", state => { if (state === "active" && activeId.current) restart(); });
    return () => { activeId.current = null; if (timer.current) clearTimeout(timer.current); sub.remove(); };
  }, [selectedId, tick, restart]);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); setNotice(success); restart(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Operasi Live gagal."); }
    finally { setBusy(false); }
  }

  const live = sync?.session;
  const role = sync?.my_role ?? null;
  const joined = sync?.my_participant?.status === "joined";
  const isHost = role === "host";
  const canModerate = role === "host" || role === "cohost" || role === "moderator";
  const active = Boolean(live && ACTIVE.includes(live.status));
  const base = selectedId ? `/v1/live/sessions/${selectedId}` : "";
  const act = (scope: string, path: string, body: Record<string, unknown> = {}) =>
    request(base + path, "POST", { ...body, idempotency_key: keyFor(scope) }).then(result => { pending.current.delete(scope); return result; });
  const transition = (next: string, version: number) =>
    request<{ session: LiveSession }>(base + "/transition", "POST", { expected_version: version, next_status: next, reason: "native_host_action" });

  async function goLive() {
    if (!live) return;
    await run(async () => {
      let version = live.version;
      if (live.status === "planned") version = (await transition("preparing", version)).session.version;
      await transition("live", version);
    }, "Siaran dimulai. Video berjalan melalui LiveKit di Web.");
  }

  async function createSession() {
    if (!title.trim()) return;
    await run(async () => {
      const result = await request<{ session: LiveSession }>("/v1/live/sessions", "POST", {
        title: title.trim(), description, visibility, template: "presentation", idempotency_key: keyFor("create"),
      });
      pending.current.delete("create"); setTitle(""); setDescription("");
      await loadLists(); setSelectedId(result.session.id);
    }, "Sesi dibuat. Buka lobby agar peserta bisa bergabung.");
  }

  async function respondInvite(item: Invitation, accept: boolean) {
    await run(async () => {
      await request(`/v1/live/sessions/${item.session_id}/invitation`, "POST", { accept, idempotency_key: keyFor(`inv:${item.id}:${accept}`) });
      await loadLists();
      if (accept) setSelectedId(item.session_id);
    }, accept ? "Undangan diterima." : "Undangan ditolak.");
  }

  function moderate(target: Participant, action: string, label: string, durationSeconds?: number) {
    const go = () => void run(() => act(`mod:${target.user_id}:${action}`, `/participants/${target.user_id}/moderate`,
      { action, reason: "native_moderation", ...(durationSeconds ? { duration_seconds: durationSeconds } : {}) }), `${label} berhasil.`);
    if (action === "ban" || action === "remove") Alert.alert(label, `${label} ${nameOf(target.profile, target.user_id)}?`, [{ text: "Batal", style: "cancel" }, { text: label, style: "destructive", onPress: go }]);
    else go();
  }

  const sessionRow = (item: LiveSession) => <Text key={item.id} onPress={() => !busy && setSelectedId(item.id)} style={{ color: selectedId === item.id ? "#11162B" : "#E1E6F8", backgroundColor: selectedId === item.id ? "#A5B4FC" : "#141B31", borderWidth: 1, borderColor: "#3A4566", borderRadius: 12, padding: 12, fontWeight: "800" }}>
    {item.title} · {STATUS[item.status] ?? item.status}{typeof item.online_count === "number" ? ` · ${item.online_count} online` : ""}{item.host ? ` · ${nameOf(item.host, item.host_user_id)}` : ""}
  </Text>;

  const speakerQueue = (sync?.participants || []).filter(item => item.hand_raised && item.status === "joined");
  const questions = events.filter(event => event.event_type === "stage_qa_submitted").slice(-10).reverse();

  return <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }} keyboardShouldPersistTaps="handled">
    <View style={{ gap: 5 }}>
      <Text style={{ color: "#A5B4FC", fontSize: 11, fontWeight: "900", letterSpacing: 2 }}>ENG-P25 · LIVE STAGE</Text>
      <Text style={{ color: "#F7F8FF", fontSize: 24, fontWeight: "900" }}>Live & Stage</Text>
      <Text style={{ color: "#A5ADC3", lineHeight: 19 }}>Undangan, lobby, chat, reaksi, angkat tangan, dan moderasi memakai kontrak FastAPI yang sama dengan Web.</Text>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: "#FCA5A5", backgroundColor: "#321D2B", padding: 10, borderRadius: 10 }}>{error}</Text>}
    {!!notice && <Text style={{ color: "#86EFAC", backgroundColor: "#12302C", padding: 10, borderRadius: 10 }}>{notice}</Text>}

    {invitations.length > 0 && <View style={card}>
      <Text style={{ color: "#F7F8FF", fontWeight: "900" }}>Undangan ({invitations.length})</Text>
      {invitations.map(item => <View key={item.id} style={{ gap: 6 }}>
        <Text style={{ color: "#E1E6F8" }}>{item.session.title} · sebagai {ROLE[item.participant_role]}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Text onPress={() => !busy && void respondInvite(item, true)} style={[primary, { flex: 1 }]}>Terima</Text>
          <Text onPress={() => !busy && void respondInvite(item, false)} style={[outline, { flex: 1 }]}>Tolak</Text>
        </View>
      </View>)}
    </View>}

    <View style={card}>
      <Text style={{ color: "#F7F8FF", fontWeight: "900" }}>Buat sesi</Text>
      <TextInput value={title} onChangeText={setTitle} placeholder="Judul sesi" placeholderTextColor="#747E9A" maxLength={160} style={input} />
      <TextInput value={description} onChangeText={setDescription} placeholder="Deskripsi (opsional)" placeholderTextColor="#747E9A" maxLength={4000} multiline style={[input, { minHeight: 70 }]} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        {(["public", "followers", "private"] as const).map(value => <Text key={value} onPress={() => setVisibility(value)} style={chip(visibility === value)}>{value === "public" ? "Publik" : value === "followers" ? "Pengikut" : "Privat"}</Text>)}
      </View>
      <Text onPress={() => !busy && void createSession()} style={[primary, { opacity: busy || !title.trim() ? 0.45 : 1 }]}>Buat Live Session</Text>
    </View>

    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={{ color: "#F7F8FF", fontWeight: "900" }}>Sedang & akan live</Text>
      <Text onPress={() => !busy && void loadLists()} style={{ color: "#A5B4FC", fontWeight: "800" }}>Muat ulang</Text>
    </View>
    {loading && <ActivityIndicator color="#A5B4FC" />}
    {!loading && discover.length === 0 && <Text style={{ color: "#747E9A" }}>Belum ada sesi publik yang aktif.</Text>}
    {discover.map(sessionRow)}
    {mine.length > 0 && <Text style={{ color: "#F7F8FF", fontWeight: "900" }}>Sesi saya</Text>}
    {mine.filter(item => !discover.some(row => row.id === item.id)).map(sessionRow)}

    {selectedId && <View style={card}>
      {!live ? <ActivityIndicator color="#A5B4FC" /> : <>
        <Text style={{ color: "#F7F8FF", fontSize: 18, fontWeight: "900" }}>{live.title}</Text>
        <Text style={{ color: live.status === "live" ? "#FCA5A5" : "#A5ADC3", fontSize: 12, fontWeight: "800" }}>
          {STATUS[live.status] ?? live.status} · {sync?.online_count ?? 0} online{role ? ` · Anda ${ROLE[role]}` : ""}{connection === "reconnecting" ? " · menyambungkan ulang…" : ""}
        </Text>
        {["live", "paused", "reconnecting"].includes(live.status) && <Text style={{ color: "#FDE68A", fontSize: 12 }}>Audio/video siaran tersedia di Allpha Web (LiveKit). Di aplikasi ini Anda tetap bisa chat, bereaksi, dan mengangkat tangan.</Text>}

        {isHost && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {live.status === "planned" && <Text onPress={() => !busy && void run(() => transition("preparing", live.version), "Lobby dibuka.")} style={chip(false)}>Buka lobby</Text>}
          {["planned", "preparing", "paused", "reconnecting"].includes(live.status) && <Text onPress={() => !busy && void goLive()} style={[chip(true), { backgroundColor: "#FCA5A5" }]}>Mulai siaran</Text>}
          {live.status === "live" && <Text onPress={() => !busy && void run(() => transition("paused", live.version), "Siaran dijeda.")} style={chip(false)}>Jeda</Text>}
          {["live", "paused", "reconnecting"].includes(live.status) && <Text onPress={() => !busy && void run(() => transition("ended", live.version), "Sesi diakhiri.")} style={chip(false)}>Akhiri</Text>}
          {["planned", "preparing"].includes(live.status) && <Text onPress={() => !busy && void run(() => transition("cancelled", live.version), "Sesi dibatalkan.")} style={chip(false)}>Batalkan</Text>}
        </View>}
        {!role && active && <Text onPress={() => !busy && void run(() => act(`join:${live.id}`, "/join"), "Berhasil bergabung.")} style={primary}>Gabung sesi</Text>}
        {role && !isHost && joined && <Text onPress={() => !busy && void run(() => act(`leave:${live.id}`, "/leave"), "Anda keluar dari sesi.")} style={outline}>Keluar sesi</Text>}

        {joined && active && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Text onPress={() => !busy && void run(() => act(`hand:${Date.now()}`, "/stage-events", { event_type: "stage_hand_raised", payload: { raised: !sync?.my_participant?.hand_raised } }), "Status tangan diperbarui.")} style={[chip(false), { backgroundColor: "#FCD34D", color: "#11162B" }]}>
            {sync?.my_participant?.hand_raised ? "Turunkan tangan" : "Angkat tangan"}
          </Text>
          {live.reactions_enabled && (Object.keys(REACTIONS) as (keyof typeof REACTIONS)[]).map(reaction => <Text key={reaction} onPress={() => !busy && void run(() => act(`react:${reaction}:${Date.now()}`, "/stage-events", { event_type: "stage_reaction_added", payload: { reaction } }), "Reaksi terkirim.")} style={chip(false)}>
            {REACTIONS[reaction]} {sync?.reactions?.[reaction] ?? 0}
          </Text>)}
        </View>}

        <Text style={{ color: "#A5B4FC", fontWeight: "900" }}>Chat</Text>
        {chat.length === 0 && <Text style={{ color: "#747E9A", fontSize: 12 }}>Belum ada pesan.</Text>}
        {chat.slice(-30).map(item => <Text key={item.id} style={{ color: "#E1E6F8", fontSize: 13 }} onLongPress={() => canModerate && void run(() => act(`hide:${item.id}`, `/chat/${item.id}/hide`, { reason: "native_moderation" }), "Pesan disembunyikan.")}>
          <Text style={{ fontWeight: "900" }}>{nameOf(item.author ?? sync?.participants.find(p => p.user_id === item.author_user_id)?.profile, item.author_user_id)}: </Text>{item.body}
        </Text>)}
        {joined && live.chat_enabled ? <View style={{ flexDirection: "row", gap: 8 }}>
          <TextInput value={message} onChangeText={setMessage} placeholder={live.chat_slow_mode_seconds ? `Slow mode ${live.chat_slow_mode_seconds} dtk` : "Tulis pesan"} placeholderTextColor="#747E9A" maxLength={500} style={[input, { flex: 1 }]} />
          <Text onPress={() => { const body = message.trim(); if (body && !busy) void run(async () => { await act(`chat:${body}`, "/chat", { body }); setMessage(""); }, "Pesan terkirim."); }} style={[primary, { paddingHorizontal: 16 }]}>Kirim</Text>
        </View> : <Text style={{ color: "#747E9A", fontSize: 12 }}>{joined ? "Chat dinonaktifkan oleh host." : "Gabung sesi untuk mengirim pesan."}</Text>}

        {joined && active && <View style={{ flexDirection: "row", gap: 8 }}>
          <TextInput value={question} onChangeText={setQuestion} placeholder="Ajukan pertanyaan (Q&A)" placeholderTextColor="#747E9A" maxLength={500} style={[input, { flex: 1 }]} />
          <Text onPress={() => { const text = question.trim(); if (text && !busy) void run(async () => { await act(`qa:${text}`, "/stage-events", { event_type: "stage_qa_submitted", payload: { text } }); setQuestion(""); }, "Pertanyaan terkirim."); }} style={[outline, { paddingHorizontal: 14 }]}>Kirim</Text>
        </View>}
        {questions.length > 0 && <>
          <Text style={{ color: "#A5B4FC", fontWeight: "900" }}>Pertanyaan</Text>
          {questions.map(event => <Text key={event.id} style={{ color: "#C0C7DA", fontSize: 12 }}>• {String(event.payload?.text ?? "")}</Text>)}
        </>}

        {canModerate && speakerQueue.length > 0 && <>
          <Text style={{ color: "#A5B4FC", fontWeight: "900" }}>Antrean bicara</Text>
          {speakerQueue.map(item => <View key={item.id} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ color: "#E1E6F8" }}>✋ {nameOf(item.profile, item.user_id)}</Text>
            {item.participant_role === "viewer" && <Text onPress={() => !busy && void run(() => act(`role:${item.user_id}:speaker`, `/participants/${item.user_id}/role`, { role: "speaker" }), "Dijadikan pembicara.")} style={chip(true)}>Undang bicara</Text>}
          </View>)}
        </>}

        <Text style={{ color: "#A5B4FC", fontWeight: "900" }}>Peserta ({(sync?.participants || []).filter(p => p.status === "joined").length})</Text>
        {(sync?.participants || []).filter(p => p.status === "joined" || p.status === "invited").map(item => <View key={item.id} style={{ gap: 4, borderTopWidth: 1, borderColor: "#29314B", paddingTop: 6 }}>
          <Text style={{ color: "#E1E6F8", fontSize: 13 }}>{item.online ? "🟢" : "⚪"} {nameOf(item.profile, item.user_id)} · {ROLE[item.participant_role]}{item.status === "invited" ? " · diundang" : ""}{item.chat_muted_until && new Date(item.chat_muted_until) > new Date() ? " · dibisukan" : ""}</Text>
          {canModerate && item.user_id !== me && item.participant_role !== "host" && item.status === "joined" && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Text onPress={() => !busy && moderate(item, item.chat_muted_until && new Date(item.chat_muted_until) > new Date() ? "unmute_chat" : "mute_chat", "Ubah bisu chat", 600)} style={chip(false)}>Bisu 10 mnt</Text>
            <Text onPress={() => !busy && moderate(item, item.media_publish_revoked ? "allow_publish" : "revoke_publish", item.media_publish_revoked ? "Izinkan siaran" : "Cabut siaran")} style={chip(false)}>{item.media_publish_revoked ? "Izinkan siaran" : "Cabut siaran"}</Text>
            <Text onPress={() => !busy && moderate(item, "remove", "Keluarkan")} style={chip(false)}>Keluarkan</Text>
            {isHost && <Text onPress={() => !busy && moderate(item, "ban", "Blokir")} style={[chip(false), { backgroundColor: "#7F1D1D" }]}>Blokir</Text>}
          </View>}
        </View>)}

        {joined && !isHost && <Text onPress={() => !busy && void run(() => act(`report:${live.id}`, "/reports", { category: "other", details: "Dilaporkan dari aplikasi native" }), "Laporan terkirim ke tim moderasi.")} style={{ color: "#FCA5A5", fontSize: 12, textAlign: "right" }}>Laporkan sesi</Text>}
      </>}
    </View>}
  </ScrollView>;
}
