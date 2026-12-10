import { getBrowserSupabase } from "./supabase";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");

export type LiveCharacterSession = {
  id: string; owner_user_id: string; agent_id: string; asset_id: string; asset_version: number;
  title: string; visibility: "private" | "public"; status: "lobby" | "live" | "paused" | "ended" | "failed";
  state_version: number; character_state: { position?: [number, number, number]; rotation_y?: number; expression?: string; gesture?: string | null; gaze?: string };
  bounds_half_extent_m: number; last_event_seq: number; is_host: boolean; last_activity_at: string;
  agent?: { id: string; display_name: string; handle?: string; avatar_url?: string | null } | null;
};
export type LiveCharacterEvent = {
  id: string; seq: number; actor_type: "human" | "agent" | "system"; actor_user_id: string | null;
  actor_agent_id: string | null; event_type: string; payload: Record<string, unknown>; created_at: string;
};
export type LiveCharacterParticipant = {
  user_id: string; role: "host" | "viewer"; avatar_position?: number[]; online: boolean;
  display_name: string; username?: string | null; avatar_url?: string | null;
};
export type LiveCharacterAsset = {
  asset_id: string; asset_version: number; asset_key?: string; display_name?: string; byte_size?: number;
  asset_url?: string | null; asset_error?: string | null; sha256?: string;
  publication_ready: boolean; disclosure: string | null;
  capabilities: { glb_container: string; skeletal_rig: string; visemes: string; animation_clips: string[]; lip_sync_supported: boolean };
};
export type LiveCharacterDetail = {
  session: LiveCharacterSession; agent: { id: string; display_name: string; disclosure?: string | null } | null;
  ai_disclosure: string; asset: LiveCharacterAsset | null; asset_status: string;
  me: { joined: boolean; role: "host" | "viewer" | null }; participants: LiveCharacterParticipant[];
  presence_window_seconds: number;
};

export async function liveCharacterRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const supabase = getBrowserSupabase();
  if (!supabase) throw new Error("Autentikasi belum dikonfigurasi.");
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw new Error("Silakan masuk kembali untuk membuka Live AI Character.");
  const response = await fetch(API_BASE + "/v1/live-characters" + path, {
    ...init, cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${data.session.access_token}`,
      ...init.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(body?.error?.message || body?.detail?.message || "Operasi Live AI Character gagal.") as Error & { code?: string; status?: number };
    err.code = body?.error?.code || body?.detail?.code;
    err.status = response.status;
    throw err;
  }
  return body as T;
}

export function newClientEventId(scope: string): string {
  return `${scope}:${crypto.randomUUID()}`;
}
