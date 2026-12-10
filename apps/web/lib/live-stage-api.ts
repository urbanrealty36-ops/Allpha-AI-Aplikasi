import { getBrowserSupabase } from "./supabase";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");

export type LiveRole = "host" | "cohost" | "speaker" | "guest" | "viewer" | "moderator";
export type LiveStatus = "planned" | "preparing" | "live" | "paused" | "reconnecting" | "ended" | "cancelled" | "failed" | "moderation_stopped";
export type LiveTemplate =
  | "podcast_studio" | "talkshow" | "presentation" | "pitching_room" | "news_stage" | "product_marketing"
  | "classroom" | "mentor_room" | "tutor_room" | "interview_room" | "analysis_room" | "collaboration_room"
  | "panel_discussion" | "workshop" | "community_event";

export type LiveProfile = { id: string; username?: string | null; display_name?: string | null; avatar_url?: string | null } | null;

export type LiveMediaPlane = {
  provider: string; status: string; media_state: string; provider_approved: boolean; activation_allowed: boolean;
  publish_subscribe_tokens_available: boolean; recording_provider_enabled: boolean; reason?: string | null;
};

export type LiveSession = {
  id: string; host_user_id: string; title: string; description: string; template: LiveTemplate;
  visibility: "public" | "followers" | "private"; status: LiveStatus; media_state: string;
  chat_enabled: boolean; chat_slow_mode_seconds: number; reactions_enabled: boolean;
  stage_state: { slide_number?: number; document_id?: string; slide_event_seq?: number };
  auto_reconnecting?: boolean; moderation_reason?: string | null; scheduled_at?: string | null;
  started_at?: string | null; ended_at?: string | null; version: number; created_at: string; updated_at: string;
  is_host?: boolean; media_plane?: LiveMediaPlane; online_count?: number; host?: LiveProfile;
};

export type LiveParticipant = {
  id: string; user_id: string; participant_role: LiveRole; status: "invited" | "joined" | "left" | "declined" | "removed";
  banned_at?: string | null; chat_muted_until?: string | null; media_publish_revoked?: boolean; hand_raised?: boolean;
  last_seen_at?: string | null; recording_consent?: boolean; online?: boolean; profile?: LiveProfile;
};

export type LiveStageEvent = { id: string; event_seq: number; actor_user_id: string | null; event_type: string; payload: Record<string, unknown>; created_at: string };
export type LiveChatMessage = { id: string; message_seq: number; author_user_id: string; body: string; created_at: string; author?: LiveProfile };

export type LiveSyncResponse = {
  session: LiveSession; my_role: LiveRole | null; my_participant: LiveParticipant | null; participants: LiveParticipant[];
  online_count: number; events: LiveStageEvent[]; chat: LiveChatMessage[]; hidden_chat_message_ids: string[];
  reactions: Record<string, number>; next_event_seq: number; next_chat_seq: number; media_plane: LiveMediaPlane; server_time: string;
};

export type LiveSessionDetail = {
  session: LiveSession; participants: LiveParticipant[]; is_host: boolean; my_participant: LiveParticipant | null;
  my_role: LiveRole | null; host: LiveProfile; preview: boolean; media_plane: LiveMediaPlane;
};

export type LiveInvitation = {
  id: string; session_id: string; participant_role: LiveRole; created_at: string;
  session: { id: string; title: string; template: LiveTemplate; status: LiveStatus; scheduled_at?: string | null };
  invited_by_profile?: LiveProfile;
};

export type LiveMediaToken = { provider: string; server_url: string; token: string; expires_at: string; can_publish: boolean; can_subscribe: boolean; role: LiveRole };

export class LiveApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

export async function liveRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const supabase = getBrowserSupabase();
  if (!supabase) throw new LiveApiError("Autentikasi Live belum dikonfigurasi.", 0, "AUTH_NOT_CONFIGURED");
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new LiveApiError("Silakan masuk kembali untuk memakai Live Stage.", 401, "AUTH_REQUIRED");
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      ...init, cache: "no-store",
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${data.session.access_token}`,
        ...init.headers,
      },
    });
  } catch {
    throw new LiveApiError("Koneksi ke layanan Live terputus.", 0, "NETWORK_ERROR");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new LiveApiError(body?.error?.message || body?.detail?.message || "Operasi Live belum dapat dikonfirmasi.",
      response.status, body?.error?.code || body?.detail?.code || "LIVE_REQUEST_FAILED");
  }
  return body as T;
}

export async function currentUserId(): Promise<string | null> {
  const supabase = getBrowserSupabase();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

export const post = <T,>(path: string, body: unknown = {}) => liveRequest<T>(path, { method: "POST", body: JSON.stringify(body) });

export const LIVE_TEMPLATES: Array<{ value: LiveTemplate; label: string }> = [
  { value: "presentation", label: "Presentasi" }, { value: "podcast_studio", label: "Podcast Studio" },
  { value: "talkshow", label: "Talkshow" }, { value: "panel_discussion", label: "Diskusi Panel" },
  { value: "classroom", label: "Kelas" }, { value: "workshop", label: "Workshop" },
  { value: "interview_room", label: "Wawancara" }, { value: "pitching_room", label: "Pitching" },
  { value: "product_marketing", label: "Product Marketing" }, { value: "news_stage", label: "News Stage" },
  { value: "mentor_room", label: "Mentor" }, { value: "tutor_room", label: "Tutor" },
  { value: "analysis_room", label: "Analisis" }, { value: "collaboration_room", label: "Kolaborasi" },
  { value: "community_event", label: "Acara Komunitas" },
];

export const ROLE_LABEL: Record<LiveRole, string> = {
  host: "Host", cohost: "Co-host", speaker: "Speaker", guest: "Tamu", viewer: "Penonton", moderator: "Moderator",
};

export const STATUS_LABEL: Record<LiveStatus, string> = {
  planned: "Direncanakan", preparing: "Lobby", live: "LIVE", paused: "Dijeda", reconnecting: "Menyambung ulang",
  ended: "Selesai", cancelled: "Dibatalkan", failed: "Gagal", moderation_stopped: "Dihentikan moderasi",
};

export const ACTIVE_STATUSES: LiveStatus[] = ["preparing", "live", "paused", "reconnecting"];

export function displayName(profile: LiveProfile | undefined, fallbackId?: string | null): string {
  return profile?.display_name || profile?.username || (fallbackId ? `Pengguna ${fallbackId.slice(0, 6)}` : "Pengguna");
}

export function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
