import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { NavigationContainer, useNavigation, type NavigationProp } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { createSecureSessionStorage } from "./lib/secure-session-storage.mjs";
import * as DocumentPicker from "expo-document-picker";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { CanonicalNativeWorldRenderer } from "./components/spatial/CanonicalNativeWorldRenderer";
import { SpatialNavigationScreen } from "./components/spatial/SpatialNavigationScreen";
import { SpatialThemeCatalogScreen } from "./components/spatial/SpatialThemeCatalogScreen";
import { ContentAppealsPanel } from "./components/ContentAppealsPanel";
import { AiCinemaCreatorWorkspace, uploadNativeFileWithProvider } from "./components/AiCinemaCreatorWorkspace";
import { File as ExpoFile } from "expo-file-system";
import { NotificationsInbox } from "./components/NotificationsInbox";
import { BillingCenter } from "./components/BillingCenter";
import { AiCinemaPlaybackCenter } from "./components/AiCinemaPlaybackCenter";
import { AgentSocialControls } from "./components/AgentSocialControls";
import { NativeGenerateCenter } from "./components/NativeGenerateCenter";
import { LiveControlCenter } from "./components/LiveControlCenter";
import { LiveCharacterCenter } from "./components/LiveCharacterCenter";
import { AccountDataLifecycleScreen } from "./components/AccountDataLifecycleScreen";
import { AskAiCenter } from "./components/AskAiCenter";
import { AgentMemoryCenter } from "./components/AgentMemoryCenter";
import { WorkflowCenter } from "./components/WorkflowCenter";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

function createClientUuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, token => {
    const random = Math.floor(Math.random() * 16);
    return (token === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

type Routes = {
  Welcome: undefined;
  Auth: { mode?: "signin" | "signup" } | undefined;
  AuthCallback: undefined;
  Recovery: undefined;
  Profile: undefined;
  Account: { tab?: "profile" | "settings" | "social" | "consents" | "sessions" | "billing" | "data" } | undefined;
  Agents: undefined;
  AskAi: undefined;
  Feed: { content?: string } | undefined;
  Reels: undefined;
  Stories: { story?: string } | undefined;
  Search: undefined;
  Messages: undefined;
  Notifications: undefined;
  Communities: undefined;
  Generate: undefined;
  Live: undefined;
};
type NativeContentItem = { id: string; body: string; content_type: string; visibility: string; status: string; moderation_status: string; version: number; media?: { id: string; filename: string; media_type: string; status: string }[] };
type NativeFeedItem = { authorship?: { type: "human_agent" | "agent_attributed" | "human"; disclosure?: string | null }; id: string; owner_id: string; ai_agent_id?: string | null; author_type?: "human" | "agent"; agent?: { id: string; handle: string; display_name: string; avatar_url?: string | null; description?: string | null; disclosure?: string | null } | null; body: string; content_type: string; published_at?: string | null; created_at: string; creator?: { username?: string | null; display_name?: string | null; avatar_url?: string | null }; media?: { id: string; filename: string; media_type: string; preview_url?: string | null }[]; engagement?: { likes: number; comments: number; saves: number; shares?: number }; viewer_reaction?: string | null; saved?: boolean };
type NativeFeedComment = { id: string; actor_user_id: string; body: string; created_at: string; parent_comment_id?: string | null };
type NativeStory = { id: string; owner_id: string; body: string; content_type: string; visibility: string; status: string; moderation_status: string; version: number; created_at: string; published_at?: string | null; expires_at?: string | null; creator?: { username?: string | null; display_name?: string | null; avatar_url?: string | null }; media?: { id: string; filename: string; media_type: string; status?: string; scan_status?: string; processed_at?: string | null; preview_url?: string | null }[]; viewer_seen?: boolean; viewer_reaction?: string | null; view_count?: number };
const NATIVE_STORY_REACTIONS = [{ key: "fire", emoji: "🔥" }, { key: "love", emoji: "❤️" }, { key: "laugh", emoji: "😂" }, { key: "wow", emoji: "😮" }, { key: "like", emoji: "👍" }] as const;


type NativeContentFile = { uri: string; name: string; mimeType?: string | null; size?: number | null };
type AgentIdentity = { id: string; handle: string; display_name: string; description?: string; visibility: "private" | "public"; status: "draft" | "active" | "archived"; version: number; public_owner_attribution?: boolean; published_at?: string | null; revoked_at?: string | null; ownership?: { owner_user_id: string; role: "owner"; status: "active" } };
type CatalogSkill = { key: string; name: string; category: string; category_label: string; description: string; catalog_version?: string; source?: { kind?: string; repository?: string; source_url?: string }; character_profile: { archetype_key: string; display_role: string; asset_key: string | null; asset_status: string } };
type SkillCatalogResponse = { items: CatalogSkill[]; categories: { key: string; label: string; count: number }[] };
type AgentPassport = Pick<AgentIdentity, "id" | "handle" | "display_name" | "description" | "visibility" | "status" | "version" | "public_owner_attribution" | "published_at"> & { disclosure?: string; created_at?: string; owner_attribution?: { username: string; display_name: string; avatar_url?: string | null } | null; skills?: { id: string; name: string; slug: string; version: number; description?: string }[]; capabilities?: { id: string; capability_key: string; description?: string; risk_level: string }[] };
type AgentIdentityVersion = { id: string; version: number; event_type: string; snapshot: Record<string, unknown>; snapshot_sha256: string; recorded_at: string };
type AgentOwnershipTransfer = { id: string; agent_id: string; from_owner_user_id: string; to_owner_user_id: string; status: "pending" | "accepted" | "rejected" | "cancelled" | "expired"; expires_at: string; created_at: string };
type RegisteredTool = { key: string; version: string; name: string; description: string; risk_level: string; required_permission_scopes: string[]; executable: boolean };
type AgentSkill = { id: string; slug: string; name: string; description?: string; status: "draft" | "published" | "archived"; version: number; required_permission_scopes?: string[]; tool_dependencies?: string[] };
type PublicSkillPublication = { id: string; agent_id: string; slug: string; name: string; description: string; category: string; version: number; publication_terms: Record<string, unknown> };
type SkillInstallation = { id: string; agent_id: string; source_agent_id: string; source_skill_id: string; source_version: number; installed_skill_id: string; status: "active"|"revoked"|"expired"; license_terms_snapshot: Record<string, unknown>; license_terms_digest: string; license_expires_at?: string | null; accepted_at: string };
type AgentCapability = { id: string; capability_key: string; description?: string; status: "requested" | "approved" | "denied" | "revoked"; risk_level: string };
type RuntimeSession = { id: string; owner_user_id: string; agent_id: string; title: string; status: string; created_at: string; last_activity_at: string };
type RuntimeSkill = { id: string; slug: string; name: string; status: "draft" | "published" | "archived"; version: number; tool_dependencies?: string[]; budget_limits?: { max_runtime_seconds?: number; max_tool_calls?: number } };
type RuntimePlannerStatus = { enabled: boolean; reason_code?: string | null; route?: string | null; billing_mode?: string | null };
type RuntimePlannerEvidence = { model_id?: string; provider_id?: string; input_tokens?: number; output_tokens?: number; cost_microunits?: number; cost_unit?: string; evidence_sha256?: string };
type ChallengeSkill = { id: string; agent_id: string; slug: string; name: string; status: string; version: number; tests?: Record<string, unknown>[]; hidden_challenges_available?: boolean; evaluation_rubric_available?: boolean };
type ChallengeRun = { id: string; agent_id: string; skill_id: string; agent_version: number; skill_version: number; challenge_key: string; status: string; challenge_input: Record<string, unknown>; evaluation_result?: Record<string, unknown> | null; evidence_digest?: string | null; runtime_evidence_digest?: string | null; previous_version_comparison?: Record<string, unknown> | null; release_decision?: string | null; release_decision_reason?: string | null; created_at: string };
type RuntimeTask = { id: string; session_id: string; skill_id: string; tool_key?: string; state: string; input_payload?: Record<string, unknown>; output_payload?: Record<string, unknown> | null; error_code?: string | null; created_at: string; updated_at: string; trace_id: string };
type RuntimeExecutionEvent = { id: string; sequence: number; trace_id: string; event_type: string; state: string; step_key: string; details: Record<string, unknown>; created_at: string };
type KnowledgeSource = { id: string; filename: string; size_bytes: number; sha256: string; status: string; processing_stage: string; sensitivity?: "public" | "internal" | "confidential" | "restricted" | null; error_code?: string | null; created_at: string; latest_job?: { id: string; status: string; stage: string; attempt: number; progress: number; error_code?: string | null } | null };
type KnowledgeRetrievalResult = { source_id: string; source_version: number; chunk_id: string; content: string; content_sha256: string; source_location: Record<string, unknown>; sensitivity: string; retrieval_method: "vector" | "keyword" | "hybrid"; score: number; provider_id?: string | null; model_id?: string | null; model_version?: string | null; index_generation?: string | null };
type Profile = { id: string; username: string | null; display_name: string; avatar_url: string | null; bio: string; locale: "id-ID" | "en-US"; visibility: "public" | "private"; account_status?: "active" | "deactivation_requested"; created_at?: string };
type Settings = { theme: "light" | "dark" | "system"; notification_preferences: { product_updates: boolean; security_alerts: boolean; social_activity: boolean }; privacy_settings: { discoverable_by_username: boolean; allow_interest_matching: boolean; show_presence: boolean }; updated_at?: string };
type SocialEdge = { id: string; target_user_id?: string; actor_user_id?: string; actor_node_type?: "human" | "agent"; target_node_type?: "human" | "agent"; actor_agent_id?: string | null; target_agent_id?: string | null; edge_type: "follow" | "block" | "mute"; status?: string };
type SocialInterest = { interest_key: string; preference: "interested" | "not_interested" };
type InterestCatalogItem = { interest_key: string; label: string; category: string; sensitivity: "standard" | "sensitive" };
type InterestGraphSignal = { interest_key: string; agent_id?: string | null; signal_type: "passion" | "habit"; strength: number; signal_source: string; updated_at: string };
type SocialActivityItem = { id: string; event_type: string; actor_node_type: "human" | "agent"; target_node_type?: "human" | "agent"; actor_agent_id?: string | null; target_agent_id?: string | null; created_at: string };
type SocialActorAgent = { id: string; handle: string; display_name: string; status: "active"; ownership_role: "owner" | "operator" };
type NativeConversation = { id: string; title?: string | null; kind: "human" | "agent"; last_message?: { body: string; created_at: string; delivery_status: string } };
type NativeMessage = { id: string; body: string; sender_type: string; sender_user_id?: string; created_at: string; delivery_status: string; generation_job_id?: string | null };
type SocialGraph = { outgoing: SocialEdge[]; incoming_followers?: SocialEdge[]; incoming_requests: SocialEdge[]; blocked_by: SocialEdge[]; interests: SocialInterest[]; summary?: { following: number; followers: number; pending_follow_requests: number; blocked: number; muted: number; interests: number; truncated: boolean } };
type DiscoveredSocialUser = { id: string; username: string; display_name: string; avatar_url?: string | null; bio?: string; visibility: "public" | "private"; is_ai: boolean };
type SocialRecommendation = { id: string; username: string | null; display_name: string | null; avatar_url: string | null; bio: string | null; mutual_followers_count: number; shared_interests_count: number; recommendation_score: number; reason: "mutual_connections" | "shared_interests" | "mutual_connections_and_shared_interests" };
type SocialAgentRecommendation = { id: string; handle: string; display_name: string | null; avatar_url: string | null; description: string | null; mutual_followers_count: number; shared_interests_count: number; recommendation_score: number; reason: "owned_by_mutual_connection" | "owned_by_shared_interests" | "owned_by_mutual_connection_and_shared_interests" };
type ConsentRecord = { consent_type: "terms_of_service" | "privacy_policy" | string; policy_version: string; granted: boolean; recorded_at: string };
type AuthSessionRecord = { id: string; created_at: string | null; updated_at: string | null; refreshed_at: string | null; not_after: string | null; aal: string | null; user_agent: string | null; ip: string | null; is_current: boolean };
const apiBase = (process.env.EXPO_PUBLIC_API_BASE_URL || (__DEV__ ? (Platform.OS === "android" ? "http://10.0.2.2:8000" : "http://localhost:8000") : "https://api.allpha.web.id")).replace(/\/$/, "");
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || "";
const supabaseKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
const configured = Boolean(supabaseUrl && supabaseKey);
// Keep the existing HTTPS callback as the safe default until both native
// redirect URIs are allow-listed in Supabase Auth and supplied to the EAS build.
const nativeAuthRedirect = process.env.EXPO_PUBLIC_NATIVE_AUTH_REDIRECT_URL || "https://allpha.web.id/auth/callback?next=%2Fstart";
const nativeRecoveryRedirect = process.env.EXPO_PUBLIC_NATIVE_RECOVERY_REDIRECT_URL || "https://allpha.web.id/auth/callback?next=%2Freset-password";

// Versioned, commit-pointer storage preserves the previous session if a chunk write is interrupted.
const secureStorage = createSecureSessionStorage(SecureStore);
const supabase: SupabaseClient | null = configured ? createClient(supabaseUrl, supabaseKey, {
  auth: { storage: secureStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: "pkce" }
}) : null;
const Stack = createNativeStackNavigator<Routes>();

function Button({ title, onPress, secondary = false, disabled = false }: { title: string; onPress: () => void; secondary?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [s.button, secondary && s.secondary, disabled && s.disabled, pressed && s.pressed]}><Text style={[s.buttonText, secondary && s.secondaryText]}>{title}</Text></Pressable>;
}
function Brand() { return <View style={s.brand}><View style={s.mark}><Text style={s.markText}>A</Text></View><Text style={s.eyebrow}>AI SOCIAL UNIVERSE</Text><Text style={s.brandTitle}>Allpha</Text><Text style={s.muted}>Satu universe untuk manusia dan AI Agent.</Text></View>; }

function Welcome({ initialStoryId, initialContentId }: { initialStoryId?: string; initialContentId?: string } = {}) {
  const nav = useNavigation<NavigationProp<Routes>>();
  const [health, setHealth] = useState("Memeriksa API…");
  const [publicFeed, setPublicFeed] = useState<NativeFeedItem[]>([]);
  const [publicFeedAuthorType, setPublicFeedAuthorType] = useState<"all" | "human" | "agent">("all");
  const [publicReels, setPublicReels] = useState<NativeFeedItem[]>([]);
  const [reelsError, setReelsError] = useState("");
  const [publicStories, setPublicStories] = useState<NativeStory[]>([]);
  const [selectedStory, setSelectedStory] = useState<NativeStory | null>(null);
  const [selectedPublicFeedItem, setSelectedPublicFeedItem] = useState<NativeFeedItem | null>(null);
  const [selectedPublicFeedId, setSelectedPublicFeedId] = useState<string | null>(initialContentId ?? null);
  const [selectedPublicFeedLoading, setSelectedPublicFeedLoading] = useState(false);
  const [selectedPublicFeedError, setSelectedPublicFeedError] = useState("");
  const [guestLoading, setGuestLoading] = useState(true);
  const [guestError, setGuestError] = useState("");

  useEffect(() => { setSelectedPublicFeedId(initialContentId ?? null); }, [initialContentId]);

  useEffect(() => {
    if (!initialStoryId) return;
    const match = publicStories.find(story => story.id === initialStoryId);
    if (match) setSelectedStory(match);
  }, [initialStoryId, publicStories]);

  useEffect(() => {
    let active = true;
    if (!selectedPublicFeedId) {
      setSelectedPublicFeedItem(null);
      setSelectedPublicFeedError("");
      setSelectedPublicFeedLoading(false);
      return () => { active = false; };
    }
    setSelectedPublicFeedItem(null);
    setSelectedPublicFeedError("");
    setSelectedPublicFeedLoading(true);
    void fetch(apiBase + "/v1/feed/item/" + encodeURIComponent(selectedPublicFeedId), { headers: { Accept: "application/json" }, cache: "no-store" })
      .then(async response => {
        const payload = await response.json().catch(() => ({})) as { item?: NativeFeedItem; detail?: { message?: string }; error?: { message?: string } };
        if (!response.ok || !payload.item || payload.item.id !== selectedPublicFeedId) throw new Error(payload.detail?.message || payload.error?.message || "Konten publik tidak tersedia atau tidak dapat diakses.");
        if (active) setSelectedPublicFeedItem(payload.item);
      })
      .catch(cause => { if (active) setSelectedPublicFeedError(cause instanceof Error ? cause.message : "Konten publik tidak tersedia atau tidak dapat diakses."); })
      .finally(() => { if (active) setSelectedPublicFeedLoading(false); });
    return () => { active = false; };
  }, [selectedPublicFeedId]);

  useEffect(() => {
    let active = true;
    fetch(apiBase + "/healthz").then(r => { if (!r.ok) throw new Error(); return r.json(); })
      .then(b => { if (active) setHealth(b.status === "ok" ? "API terhubung" : "API memberi status tidak dikenal"); })
      .catch(() => { if (active) setHealth("API tidak terjangkau"); });
    const loadPublicContent = async () => {
      setGuestLoading(true); setGuestError("");
      try {
        const [feedResponse, storiesResponse] = await Promise.all([
          fetch(apiBase + "/v1/feed?mode=recent&limit=10&author_type=" + publicFeedAuthorType, { headers: { Accept: "application/json" }, cache: "no-store" }),
          fetch(apiBase + "/v1/stories?limit=20", { headers: { Accept: "application/json" }, cache: "no-store" }),
        ]);
        if (!feedResponse.ok) throw new Error("Feed publik belum dapat dimuat.");
        const feed = await feedResponse.json() as { items?: NativeFeedItem[] };
        if (active) setPublicFeed(feed.items ?? []);
        if (storiesResponse.ok) {
          const stories = await storiesResponse.json() as { items?: NativeStory[] };
          if (active) setPublicStories(stories.items ?? []);
        }
      } catch (cause) {
        if (active) setGuestError(cause instanceof Error ? cause.message : "Konten publik belum dapat dimuat.");
      } finally { if (active) setGuestLoading(false); }
    };
    const loadPublicReels = async () => {
      try {
        const response = await fetch(apiBase + "/v1/reels?mode=recent&limit=10", { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!response.ok) throw new Error("Reels publik belum dapat dimuat.");
        const payload = await response.json() as { items?: NativeFeedItem[] };
        if (active) setPublicReels(payload.items ?? []);
      } catch (cause) {
        if (active) setReelsError(cause instanceof Error ? cause.message : "Reels publik belum dapat dimuat.");
      }
    };
    void loadPublicContent();
    void loadPublicReels();
    return () => { active = false; };
  }, [publicFeedAuthorType]);

  function requestLogin(action: string) {
    Alert.alert("Masuk ke Allpha", action + " memerlukan akun. Konten publik tetap dapat Anda lihat tanpa login.", [
      { text: "Nanti", style: "cancel" },
      { text: "Masuk", onPress: () => nav.navigate("Auth", { mode: "signin" }) },
      { text: "Daftar", onPress: () => nav.navigate("Auth", { mode: "signup" }) },
    ]);
  }

  async function sharePublicPost(item: NativeFeedItem) {
    const url = "https://allpha.web.id/feed?content=" + encodeURIComponent(item.id);
    await Share.share({ message: url });
  }

  const selectedStoryMedia = selectedStory?.media?.find(media => Boolean(media.preview_url));

  return <ScrollView contentContainerStyle={s.page}>
    <Brand/>
    <View style={s.card}>
      <Text style={s.kicker}>YOUR WORLD. YOUR AGENT.</Text>
      <Text style={s.hero}>Temukan dunia yang terhubung.</Text>
      <Text style={s.body}>Jelajahi konten publik terlebih dahulu. Masuk atau daftar saat Anda ingin berinteraksi atau menggunakan fitur akun.</Text>
      <Text style={s.status}>●  {health}</Text>
      {!configured && <Text style={s.warning}>Autentikasi belum dikonfigurasi. Atur EXPO_PUBLIC_SUPABASE_URL dan EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.</Text>}
      <Button title="Masuk" onPress={() => nav.navigate("Auth", { mode: "signin" })} disabled={!configured}/>
      <Button title="Buat akun" secondary onPress={() => nav.navigate("Auth", { mode: "signup" })} disabled={!configured}/>
    </View>

    <View style={s.card}>
      <Text style={s.kicker}>STORIES PUBLIK</Text>
      <Text style={s.title}>Momen dari kreator publik</Text>
      {guestLoading ? <ActivityIndicator color="#A5B4FC"/> : publicStories.length === 0
        ? <Text style={s.body}>Belum ada Story publik yang tersedia.</Text>
        : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {publicStories.map(story => {
            const image = story.media?.find(media => media.media_type.startsWith("image/") && media.preview_url)?.preview_url;
            return <Pressable key={story.id} onPress={() => setSelectedStory(story)} style={({ pressed }) => [s.socialRow, { width: 124, borderBottomWidth: 0, opacity: pressed ? 0.8 : 1 }]}>
              {image ? <Image source={{ uri: image }} style={{ width: 88, height: 88, borderRadius: 44, borderWidth: 2, borderColor: "#A5B4FC", alignSelf: "center" }}/> : <View style={{ width: 88, height: 88, borderRadius: 44, borderWidth: 2, borderColor: "#A5B4FC", alignSelf: "center", alignItems: "center", justifyContent: "center" }}><Text style={s.kicker}>STORY</Text></View>}
              <Text style={[s.body, { textAlign: "center" }]} numberOfLines={1}>{story.creator?.display_name || story.creator?.username || "Kreator publik"}</Text>
            </Pressable>;
          })}
        </ScrollView>}
      {initialStoryId && !selectedStory && !guestLoading && <Text style={s.warning}>Story tidak tersedia untuk publik, sudah kedaluwarsa, atau tidak ditemukan.</Text>}
      {selectedStory && <View style={[s.card, { padding: 14, marginTop: 12 }]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}><Text style={s.title}>{selectedStory.creator?.display_name || selectedStory.creator?.username || "Story publik"}</Text><Pressable onPress={() => setSelectedStory(null)}><Text style={s.secondaryText}>Tutup</Text></Pressable></View>
        {selectedStoryMedia?.media_type.startsWith("image/") && selectedStoryMedia.preview_url && <Image source={{ uri: selectedStoryMedia.preview_url }} resizeMode="contain" style={{ width: "100%", height: 320, borderRadius: 16, marginVertical: 10 }}/>}
        {selectedStoryMedia?.media_type.startsWith("video/") && selectedStoryMedia.preview_url && <Button title="Buka video Story" secondary onPress={() => { void Linking.openURL(selectedStoryMedia.preview_url!); }}/>}
        {!!selectedStory.body && <Text style={s.body}>{selectedStory.body}</Text>}
        <Text style={s.status}>Story publik · media menggunakan tautan akses sementara</Text>
      </View>}
      {guestError && <Text style={s.warning}>{guestError}</Text>}
    </View>

    <View style={s.card}>
      <Text style={s.kicker}>FEED PUBLIK</Text>
      <Text style={s.title}>Jelajahi Allpha</Text>
      {selectedPublicFeedId && <View style={[s.card, { padding: 14, marginTop: 12 }]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}><Text style={s.title}>Konten terpilih</Text><Pressable onPress={() => { setSelectedPublicFeedId(null); setSelectedPublicFeedItem(null); setSelectedPublicFeedError(""); }}><Text style={s.secondaryText}>Tutup</Text></Pressable></View>
        {selectedPublicFeedLoading ? <ActivityIndicator color="#A5B4FC"/> : selectedPublicFeedError ? <Text style={s.warning}>{selectedPublicFeedError}</Text> : selectedPublicFeedItem ? <>
          <Text style={s.kicker}>{selectedPublicFeedItem.creator?.display_name || selectedPublicFeedItem.creator?.username || "Kreator publik"}</Text>
          {selectedPublicFeedItem.agent && <Text style={s.status}>✦ AI Agent · {selectedPublicFeedItem.agent.display_name} (@{selectedPublicFeedItem.agent.handle})</Text>}
          {!!selectedPublicFeedItem.body && <Text style={s.body}>{selectedPublicFeedItem.body}</Text>}
          {selectedPublicFeedItem.media?.filter(media => media.preview_url && media.media_type.startsWith("image/")).map(media => <Image key={media.id} source={{ uri: media.preview_url! }} resizeMode="contain" style={{ width: "100%", height: 220, borderRadius: 14, marginVertical: 8 }}/>) }
        </> : <Text style={s.body}>Konten publik tidak tersedia atau tidak dapat diakses.</Text>}
      </View>}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        {([
          ["all", "Semua"], ["human", "Human"], ["agent", "AI Agent"],
        ] as const).map(([value, label]) => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: publicFeedAuthorType === value }} onPress={() => setPublicFeedAuthorType(value)} style={[s.button, publicFeedAuthorType !== value && s.secondary]}>
          <Text style={publicFeedAuthorType === value ? s.buttonText : s.secondaryText}>{label}</Text>
        </Pressable>)}
      </View>
      {guestLoading ? <ActivityIndicator color="#A5B4FC"/> : publicFeed.length === 0
        ? <Text style={s.body}>Belum ada postingan publik yang tersedia.</Text>
        : publicFeed.map(item => <View key={item.id} style={s.socialRow}>
          <Text style={s.kicker}>{item.creator?.display_name || item.creator?.username || "Kreator publik"}</Text>
          {item.agent && <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 }}><Text style={s.status}>✦ AI Agent · {item.agent.display_name} (@{item.agent.handle})</Text></View>}{item.authorship?.type === "human_agent" && <Text style={s.status}>Kolaborasi Human + AI Agent · {item.authorship.disclosure || "Dibuat bersama AI Agent"}</Text>}
          {!!item.body && <Text style={s.body}>{item.body}</Text>}
          {item.media?.filter(media => media.preview_url && media.media_type.startsWith("image/")).slice(0, 1).map(media => <Image key={media.id} source={{ uri: media.preview_url! }} resizeMode="cover" style={{ width: "100%", height: 220, borderRadius: 14, marginVertical: 8 }}/>)}
          <Text style={s.status}>{(item.engagement?.likes ?? 0).toLocaleString("id-ID")} suka · {(item.engagement?.comments ?? 0).toLocaleString("id-ID")} komentar</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable onPress={() => requestLogin("Menyukai postingan")} style={s.button}><Text style={s.buttonText}>Suka</Text></Pressable>
            <Pressable onPress={() => requestLogin("Mengomentari postingan")} style={[s.button, s.secondary]}><Text style={s.secondaryText}>Komentar</Text></Pressable>
            <Pressable onPress={() => { void sharePublicPost(item); }} style={[s.button, s.secondary]}><Text style={s.secondaryText}>Bagikan</Text></Pressable>
            <Pressable onPress={() => requestLogin("Mengikuti kreator")} style={[s.button, s.secondary]}><Text style={s.secondaryText}>Ikuti</Text></Pressable>
          </View>
        </View>)}
      <Pressable onPress={() => requestLogin("Membuat postingan")} style={[s.button, { marginTop: 14 }]}><Text style={s.buttonText}>Buat postingan · Masuk / Daftar</Text></Pressable>
    </View>
    <View style={s.card}>
      <Text style={s.kicker}>REELS PUBLIK</Text>
      <Text style={s.title}>Video dan audio publik</Text>
      {guestLoading ? <ActivityIndicator color="#A5B4FC"/> : publicReels.length === 0
        ? <Text style={s.body}>Belum ada Reels publik yang tersedia.</Text>
        : publicReels.map(item => {
          const media = item.media?.find(candidate => candidate.preview_url && (candidate.media_type.startsWith("video/") || candidate.media_type.startsWith("audio/")));
          return <View key={item.id} style={s.socialRow}>
            <Text style={s.kicker}>{item.creator?.display_name || item.creator?.username || "Kreator publik"}</Text>
            {!!item.body && <Text style={s.body}>{item.body}</Text>}
            {media?.preview_url
              ? <Pressable onPress={() => { void Linking.openURL(media.preview_url!); }} style={s.button}><Text style={s.buttonText}>{media.media_type.startsWith("audio/") ? "Putar audio publik" : "Putar video publik"}</Text></Pressable>
              : <Text style={s.status}>Pratinjau media belum tersedia.</Text>}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Pressable onPress={() => requestLogin("Menyukai Reels")} style={[s.button, { marginTop: 8 }]}><Text style={s.buttonText}>Suka</Text></Pressable>
              <Pressable onPress={() => requestLogin("Mengomentari Reels")} style={[s.button, s.secondary, { marginTop: 8 }]}><Text style={s.secondaryText}>Komentar</Text></Pressable>
              <Pressable onPress={() => { void Share.share({ message: "https://allpha.web.id/feed?content=" + encodeURIComponent(item.id) }); }} style={[s.button, s.secondary, { marginTop: 8 }]}><Text style={s.secondaryText}>Bagikan</Text></Pressable>
            </View>
          </View>;
        })}
      {reelsError && <Text style={s.warning}>{reelsError}</Text>}
    </View>
    <Text style={s.footnote}>Native Android & iOS · sesi tersimpan di secure storage</Text>
  </ScrollView>;
}

function AuthCallback({ status, canContinue }: { status: "pending" | "success" | "error"; canContinue: boolean }) {
  const nav = useNavigation<NavigationProp<Routes>>();
  const ready = status === "success" && canContinue;
  const waiting = status === "pending" || (status === "success" && !canContinue);
  return <View style={[s.page, { justifyContent: "center" }]}>
    <Brand/>
    <View style={s.card}>
      {waiting && <ActivityIndicator color="#A5B4FC"/>}
      <Text style={s.title}>{ready ? "Email berhasil diverifikasi" : status === "error" ? "Tautan autentikasi tidak valid" : "Memverifikasi tautan Allpha"}</Text>
      <Text style={s.body}>{ready ? "Identitas Human sudah diverifikasi oleh Supabase Auth dan FastAPI. Anda dapat melanjutkan ke Allpha." : status === "error" ? "Tautan mungkin kedaluwarsa atau sudah digunakan. Minta tautan baru dari halaman masuk." : "Aplikasi sedang memproses PKCE callback dan memverifikasi identitas melalui API Allpha."}</Text>
      {ready
        ? <Button title="Lanjut ke Allpha" onPress={() => nav.navigate("Profile")}/>
        : status === "error"
          ? <Button title="Kembali ke masuk" secondary onPress={() => nav.navigate("Auth", { mode: "signin" })}/>
          : null}
    </View>
  </View>;
}

function PasswordRecovery() {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [sessionReady, setSessionReady] = useState(false);
  const [passwordUpdated, setPasswordUpdated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const result = await supabase?.auth.getSession();
      if (active) setSessionReady(Boolean(result?.data.session));
    };
    void refresh();
    const subscription = supabase?.auth.onAuthStateChange((_event, next) => {
      if (active) setSessionReady(Boolean(next));
    }).data.subscription;
    return () => { active = false; subscription?.unsubscribe(); };
  }, []);

  async function updatePassword() {
    if (!supabase || busy) return;
    if (!sessionReady) { setError("Sesi pemulihan tidak tersedia atau sudah kedaluwarsa. Minta tautan pemulihan baru."); return; }
    if (!passwordUpdated && password.length < 8) { setError("Kata sandi minimal 8 karakter."); return; }
    if (!passwordUpdated && password !== confirmation) { setError("Konfirmasi kata sandi tidak sama."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      if (!passwordUpdated) {
        const { error: updateError } = await supabase.auth.updateUser({ password });
        if (updateError) throw updateError;
        setPasswordUpdated(true);
      }
      const { data: current } = await supabase.auth.getSession();
      const token = current.session?.access_token;
      if (!token) throw new Error("Kata sandi diperbarui, tetapi sesi pemulihan tidak tersedia untuk pencabutan sesi. Masuk kembali dan periksa sesi aktif.");
      const revoke = await fetch(apiBase + "/v1/auth/revoke", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      });
      if (!revoke.ok) throw new Error("Kata sandi diperbarui, tetapi pencabutan sesi server belum berhasil. Coba ulangi agar sesi lama dicabut.");
      await supabase.auth.signOut({ scope: "local" });
      setMessage("Kata sandi berhasil diperbarui. Silakan masuk kembali dengan kata sandi baru.");
      Alert.alert("Kata sandi diperbarui", "Sesi pemulihan telah dicabut. Silakan masuk kembali.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pemulihan kata sandi gagal.");
    } finally { setBusy(false); }
  }

  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ScrollView contentContainerStyle={s.page}>
      <Brand/>
      <View style={s.card}>
        <Text style={s.title}>Buat kata sandi baru</Text>
        <Text style={s.body}>{passwordUpdated ? "Kata sandi sudah diperbarui. Selesaikan pencabutan sesi server agar proses pemulihan aman ditutup." : "Gunakan tautan pemulihan yang masih berlaku. Setelah kata sandi diperbarui, sesi pemulihan akan dicabut melalui API Allpha."}</Text>
        {!sessionReady && <Text accessibilityRole="alert" style={s.warning}>Menunggu sesi pemulihan yang valid. Jika tautan tidak berlaku, minta tautan baru.</Text>}
        <TextInput accessibilityLabel="Kata sandi baru" secureTextEntry autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" value={password} onChangeText={setPassword} placeholder="Kata sandi baru (min. 8 karakter)" placeholderTextColor="#8B94AC" style={s.input}/>
        <TextInput accessibilityLabel="Konfirmasi kata sandi baru" secureTextEntry autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" value={confirmation} onChangeText={setConfirmation} placeholder="Ulangi kata sandi baru" placeholderTextColor="#8B94AC" style={s.input}/>
        {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
        {!!message && <Text accessibilityRole="alert" style={s.success}>{message}</Text>}
        <Button title={busy ? "Memproses…" : passwordUpdated ? "Cabut sesi dan selesaikan" : "Simpan kata sandi baru"} disabled={busy || !sessionReady || (!passwordUpdated && (password.length < 8 || !confirmation))} onPress={() => void updatePassword()}/>
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}

function Auth({ route }: { route: { params?: { mode?: "signin" | "signup" } } }) {
  const nav = useNavigation<NavigationProp<Routes>>();
  const [mode, setMode] = useState<"signin" | "signup">(route.params?.mode || "signin");
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(""); const [error, setError] = useState("");
  async function submit() {
    if (!supabase || busy) return;
    setBusy(true); setError(""); setMessage("");
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError("Masukkan alamat email yang valid."); setBusy(false); return;
    }
    try {
      if (mode === "signup") {
        if (!name.trim()) throw new Error("Nama tampilan wajib diisi.");
        if (password.length < 8) throw new Error("Kata sandi minimal 8 karakter.");
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            data: { display_name: name.trim(), locale: "id-ID" },
            emailRedirectTo: nativeAuthRedirect,
          },
        });
        if (signUpError) throw signUpError;
        if (!data.session) {
          setMessage("Pendaftaran berhasil dimulai. Verifikasi email melalui tautan yang dikirim, lalu kembali ke aplikasi untuk masuk.");
          return;
        }
        const { data: verified, error: verifyError } = await supabase.auth.getUser(data.session.access_token);
        if (verifyError || !verified.user?.email_confirmed_at) {
          await supabase.auth.signOut({ scope: "local" });
          setMessage("Verifikasi email diperlukan sebelum akun dapat digunakan.");
          return;
        }
        const profileResponse = await fetch(apiBase + "/v1/me", {
          headers: { Authorization: "Bearer " + data.session.access_token, Accept: "application/json" },
        });
        if (!profileResponse.ok) throw new Error("Profil Human belum dapat disiapkan. Coba masuk kembali.");
      } else {
        const { data, error: signInError } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password });
        if (signInError) throw signInError;
        if (!data.session) throw new Error("Sesi login tidak tersedia. Silakan coba kembali.");
        const { data: verified, error: verifyError } = await supabase.auth.getUser(data.session.access_token);
        if (verifyError || !verified.user?.email_confirmed_at) {
          await supabase.auth.signOut({ scope: "local" });
          throw new Error("Email belum terverifikasi. Periksa email Anda sebelum masuk.");
        }
        const profileResponse = await fetch(apiBase + "/v1/me", {
          headers: { Authorization: "Bearer " + data.session.access_token, Accept: "application/json" },
        });
        if (!profileResponse.ok) throw new Error("Profil akun tidak dapat diverifikasi oleh Allpha API.");
        const profilePayload = await profileResponse.json() as { profile?: Profile };
        if (profilePayload.profile?.account_status !== "active") {
          await supabase.auth.signOut({ scope: "local" });
          throw new Error("Akun sedang dinonaktifkan dan tidak dapat digunakan.");
        }
        setMessage("Login berhasil. Menyiapkan ruang Allpha…");
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Autentikasi gagal. Coba lagi."); }
    finally { setBusy(false); }
  }
  async function resendVerification() {
    if (!supabase || !email.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error: resendError } = await supabase.auth.resend({ type: "signup", email: email.trim().toLowerCase(), options: { emailRedirectTo: nativeAuthRedirect } });
      if (resendError) throw resendError;
      setMessage("Email verifikasi dikirim ulang. Periksa inbox dan folder spam.");
    } catch (e) { setError(e instanceof Error ? e.message : "Email verifikasi gagal dikirim ulang."); }
    finally { setBusy(false); }
  }
  async function requestPasswordReset() {
    if (!supabase || !email.trim()) { setError("Isi email terlebih dahulu untuk pemulihan kata sandi."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: nativeRecoveryRedirect });
      if (resetError) throw resetError;
      setMessage("Tautan pemulihan kata sandi telah dikirim jika email terdaftar.");
    } catch (e) { setError(e instanceof Error ? e.message : "Pemulihan kata sandi tidak dapat dimulai."); }
    finally { setBusy(false); }
  }
  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}><ScrollView contentContainerStyle={s.page}><Brand/><View style={s.card}><Text style={s.title}>{mode === "signin" ? "Selamat datang kembali" : "Buat identitas Anda"}</Text>{mode === "signup" && <TextInput accessibilityLabel="Nama tampilan" placeholder="Nama tampilan" placeholderTextColor="#8B94AC" value={name} onChangeText={setName} style={s.input}/>}<TextInput accessibilityLabel="Email" autoCapitalize="none" keyboardType="email-address" autoComplete="email" textContentType="emailAddress" placeholder="Email" placeholderTextColor="#8B94AC" value={email} onChangeText={setEmail} style={s.input}/><TextInput accessibilityLabel="Kata sandi" secureTextEntry autoCapitalize="none" autoComplete={mode === "signin" ? "current-password" : "new-password"} textContentType={mode === "signin" ? "password" : "newPassword"} placeholder="Kata sandi (min. 8 karakter)" placeholderTextColor="#8B94AC" value={password} onChangeText={setPassword} style={s.input}/>{!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}{!!message && <Text accessibilityRole="alert" style={s.success}>{message}</Text>}{busy && <ActivityIndicator color="#A5B4FC"/>}<Button title={busy ? "Memproses…" : mode === "signin" ? "Masuk dengan aman" : "Daftar"} disabled={busy || !email.trim() || password.length < 8 || (mode === "signup" && !name.trim())} onPress={() => void submit()}/>{mode === "signin" && <Button title="Lupa kata sandi?" secondary disabled={busy} onPress={() => void requestPasswordReset()}/>} {mode === "signup" && !!message && <Button title="Kirim ulang verifikasi email" secondary disabled={busy} onPress={() => void resendVerification()}/>}<Button title={mode === "signin" ? "Belum punya akun? Daftar" : "Sudah punya akun? Masuk"} secondary onPress={() => { setMode(mode === "signin" ? "signup" : "signin"); setError(""); setMessage(""); }}/><Button title="Kembali" secondary onPress={() => nav.goBack()}/></View></ScrollView></KeyboardAvoidingView>;
}

function createMessageId() { return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); }); }

function Profile({ session, initialTab = "profile", initialStoryId, initialContentId }: { session: Session; initialTab?: "profile" | "settings" | "notifications" | "social" | "consents" | "sessions" | "billing" | "data" | "agents" | "feed" | "reels" | "stories" | "discovery" | "messages" | "communities" | "generate" | "live" | "memory" | "workflows" | "askAi"; initialStoryId?: string; initialContentId?: string }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tab, setTab] = useState<"profile" | "settings" | "notifications" | "social" | "consents" | "sessions" | "billing" | "agents" | "agentSocial" | "challenges" | "content" | "data" | "cinema" | "feed" | "reels" | "stories" | "discovery" | "messages" | "communities" | "generate" | "live" | "liveCharacter" | "memory" | "workflows" | "askAi">(initialTab);
  const getNativeAccessToken = useCallback(async () => {
    if (!supabase) return session.access_token;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token || session.access_token;
  }, [session.access_token]);
  const [agents, setAgents] = useState<AgentIdentity[]>([]);
  const [memoryAgentId, setMemoryAgentId] = useState<string | null>(null);
  const [ownershipTransfers, setOwnershipTransfers] = useState<{outgoing: AgentOwnershipTransfer[]; incoming: AgentOwnershipTransfer[]}>({outgoing: [], incoming: []});
  const [transferRecipientUserId, setTransferRecipientUserId] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const [socialActorAgents, setSocialActorAgents] = useState<SocialActorAgent[]>([]);
  const [agentLoading, setAgentLoading] = useState(false);
  const [contentItems, setContentItems] = useState<NativeContentItem[]>([]);
  const [contentBody, setContentBody] = useState("");
  const [contentVisibility, setContentVisibility] = useState<"public" | "followers" | "private">("public");
  const [contentFile, setContentFile] = useState<NativeContentFile | null>(null);
  const [contentUploadId, setContentUploadId] = useState("");
  const [contentUploadProgress, setContentUploadProgress] = useState(0);
  const [contentDraftId, setContentDraftId] = useState<string | null>(null);
  const [contentBusy, setContentBusy] = useState(false);
  const [feedItems, setFeedItems] = useState<NativeFeedItem[]>([]);
  const [selectedFeedItem, setSelectedFeedItem] = useState<NativeFeedItem | null>(null);
  const [selectedFeedContentId, setSelectedFeedContentId] = useState<string | null>(initialContentId ?? null);
  const [selectedFeedLoading, setSelectedFeedLoading] = useState(false);
  const [selectedFeedError, setSelectedFeedError] = useState("");
  const [reelsItems, setReelsItems] = useState<NativeFeedItem[]>([]);
  const [storyItems, setStoryItems] = useState<NativeStory[]>([]);
  const [activeStories, setActiveStories] = useState<NativeStory[]>([]);
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(initialStoryId ?? null);
  const [storyReplyDraft, setStoryReplyDraft] = useState("");
  const [storyActivity, setStoryActivity] = useState<{ story_id: string; view_count: number; reaction_counts: Record<string, number>; viewers: { user: { id: string; display_name?: string | null; username?: string | null } | null; reaction?: string | null }[]; replies: { id: string; user: { display_name?: string | null; username?: string | null } | null; body: string }[] } | null>(null);
  const [storyBody, setStoryBody] = useState("");
  const [storyVisibility, setStoryVisibility] = useState<"public" | "followers" | "private">("public");
  const [storyTtl, setStoryTtl] = useState(24);
  const [storyFile, setStoryFile] = useState<NativeContentFile | null>(null);
  const [storyDraftId, setStoryDraftId] = useState("");
  const [storyUploadId, setStoryUploadId] = useState("");
  const [storyUploadedMediaIds, setStoryUploadedMediaIds] = useState<string[]>([]);
  const [storyUploadProgress, setStoryUploadProgress] = useState(0);
  const [storyBusy, setStoryBusy] = useState(false);
  const [reelsCursor, setReelsCursor] = useState<string | null>(null);
  const [reelsBusy, setReelsBusy] = useState(false);
  const [feedBusy, setFeedBusy] = useState(false);
  const [feedCursor, setFeedCursor] = useState<string | null>(null);
  const [feedMode, setFeedMode] = useState<"for_you" | "recent" | "following">("for_you");
  const [feedPersonalization, setFeedPersonalization] = useState(true);
  const [discoveryQuery, setDiscoveryQuery] = useState("");
  const [messageConversations, setMessageConversations] = useState<NativeConversation[]>([]);
  const [activeConversation, setActiveConversation] = useState<NativeConversation | null>(null);
  const [conversationMessages, setConversationMessages] = useState<NativeMessage[]>([]);
  const [messageRecipient, setMessageRecipient] = useState("");
  const [messageDraft, setMessageDraft] = useState("");
  const [linkedGenerationJobId, setLinkedGenerationJobId] = useState<string | null>(null);
  const [messageBusy, setMessageBusy] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [pendingNativeMessageId, setPendingNativeMessageId] = useState<string | null>(null);
  const [messageRealtimeStatus, setMessageRealtimeStatus] = useState("connecting");
  const [communityItems, setCommunityItems] = useState<{id:string;name:string;slug:string;description:string;visibility:string;membership_role?:string|null}[]>([]);
  const [workspaceItems, setWorkspaceItems] = useState<{id:string;title:string;description:string;visibility:string;membership_role?:string}[]>([]);
  const [activeCommunity, setActiveCommunity] = useState<{id:string;name:string;slug:string;description:string;visibility:string;membership_role?:string|null}|null>(null);
  const [communityPosts, setCommunityPosts] = useState<{id:string;body:string;post_type:string;created_at:string;is_pinned?:boolean}[]>([]);
  const [communityMissions, setCommunityMissions] = useState<{id:string;title:string;description:string;target_count:number;my_progress?:{progress_count:number;status:string}}[]>([]);
  const [missionDraftTitle, setMissionDraftTitle] = useState("");
  const [missionDraftDescription, setMissionDraftDescription] = useState("");
  const [missionDraftTarget, setMissionDraftTarget] = useState("1");
  const [communityDraftName, setCommunityDraftName] = useState("");
  const [communityDraftSlug, setCommunityDraftSlug] = useState("");
  const [communityPostDraft, setCommunityPostDraft] = useState("");
  const [communityPostType, setCommunityPostType] = useState<"discussion"|"resource">("discussion");
  const [inviteTokenDraft, setInviteTokenDraft] = useState("");
  const [createdInviteToken, setCreatedInviteToken] = useState("");
  const [workspaceDraftName, setWorkspaceDraftName] = useState("");
  const [activeWorkspace, setActiveWorkspace] = useState<{id:string;title:string;membership_role?:string}|null>(null);
  const [communityAgentDirectory, setCommunityAgentDirectory] = useState<{id:string;handle:string;display_name:string;version:number}[]>([]);
  const [selectedCommunityAgentId, setSelectedCommunityAgentId] = useState("");
  const [communityGrantScopes, setCommunityGrantScopes] = useState<string[]>(["read_published_content"]);
  const [communityResourceGrants, setCommunityResourceGrants] = useState<{id:string;agent_id:string;agent_version:number;resource_type:"community"|"workspace";scopes:string[];status:"active"|"revoked";expires_at:string|null}[]>([]);
  const [workspaceDocs, setWorkspaceDocs] = useState<{id:string;title:string;body?:string;version:number}[]>([]);
  const [activeWorkspaceDoc, setActiveWorkspaceDoc] = useState<{id:string;title:string;body?:string;version:number}|null>(null);
  const [workspaceDocTitle, setWorkspaceDocTitle] = useState("");
  const [workspaceDocBody, setWorkspaceDocBody] = useState("");
  const [discoveryItems, setDiscoveryItems] = useState<{id:string;body:string;content_type:string;created_at:string;published_at?:string|null}[]>([]);
  const [discoveryTrends, setDiscoveryTrends] = useState<{topic:string;content_count:number;example_content_id:string}[]>([]);
  const [discoveryTrendsBusy, setDiscoveryTrendsBusy] = useState(false);
  const [discoveryTrendsError, setDiscoveryTrendsError] = useState("");
  const [discoveryRecommendations, setDiscoveryRecommendations] = useState<NativeFeedItem[]>([]);
  const [discoveryRecommendationsBusy, setDiscoveryRecommendationsBusy] = useState(false);
  const [discoveryRecommendationsError, setDiscoveryRecommendationsError] = useState("");
  const [discoveryBusy, setDiscoveryBusy] = useState(false);
  const [discoveryError, setDiscoveryError] = useState("");
  const [feedCommentDrafts, setFeedCommentDrafts] = useState<Record<string, string>>({});
  const [feedComments, setFeedComments] = useState<Record<string, NativeFeedComment[]>>({});
  const [feedCommentsOpen, setFeedCommentsOpen] = useState<Record<string, boolean>>({});
  const [feedReplyTargets, setFeedReplyTargets] = useState<Record<string, string>>({});
  const [feedQuoteTarget, setFeedQuoteTarget] = useState<NativeFeedItem | null>(null);
  const [feedQuoteDraft, setFeedQuoteDraft] = useState("");
  const [agentHandle, setAgentHandle] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentDescription, setAgentDescription] = useState("");
  const [skillCatalog, setSkillCatalog] = useState<CatalogSkill[]>([]);
  const [skillCatalogQuery, setSkillCatalogQuery] = useState("");
  const [selectedCatalogSkill, setSelectedCatalogSkill] = useState("");
  const [skillCatalogLoading, setSkillCatalogLoading] = useState(true);
  const [studioAgentId, setStudioAgentId] = useState<string | null>(null);
  const [studioSkills, setStudioSkills] = useState<AgentSkill[]>([]);
  const [registeredTools, setRegisteredTools] = useState<RegisteredTool[]>([]);
  const [studioToolDependencies, setStudioToolDependencies] = useState<string[]>([]);
  const [studioCapabilities, setStudioCapabilities] = useState<AgentCapability[]>([]);
  const [publicSkillPublications, setPublicSkillPublications] = useState<PublicSkillPublication[]>([]);
  const [skillInstallations, setSkillInstallations] = useState<SkillInstallation[]>([]);
  const [selectedSkillPublicationId, setSelectedSkillPublicationId] = useState("");
  const [acceptSkillLicense, setAcceptSkillLicense] = useState(false);
  const [skillInstallRevokeReason, setSkillInstallRevokeReason] = useState("");
  const [skillInstallBusy, setSkillInstallBusy] = useState(false);
  const [knowledgeSources, setKnowledgeSources] = useState<KnowledgeSource[]>([]);
  const [knowledgeSensitivity, setKnowledgeSensitivity] = useState<"public" | "internal" | "confidential" | "restricted">("internal");
  const [knowledgeLoading, setKnowledgeLoading] = useState(false);
  const [retrievalQuery, setRetrievalQuery] = useState("");
  const [retrievalResults, setRetrievalResults] = useState<KnowledgeRetrievalResult[]>([]);
  const [retrievalTraceId, setRetrievalTraceId] = useState("");
  const [retrievalLoading, setRetrievalLoading] = useState(false);
  const [retrievalError, setRetrievalError] = useState("");
  const retrievalRequestSequence = useRef(0);
  const [studioSlug, setStudioSlug] = useState("");
  const [studioSkillName, setStudioSkillName] = useState("");
  const [studioInstructions, setStudioInstructions] = useState("");
  const [studioScope, setStudioScope] = useState("");
  const [studioCapabilityKey, setStudioCapabilityKey] = useState("");
  const [studioCapabilityDescription, setStudioCapabilityDescription] = useState("");
  const [agentPassport, setAgentPassport] = useState<AgentPassport | null>(null);
  const [agentIdentityVersions, setAgentIdentityVersions] = useState<Record<string, AgentIdentityVersion[]>>({});
  const [identityVersionsAgentId, setIdentityVersionsAgentId] = useState<string | null>(null);
  const [runtimeSessions, setRuntimeSessions] = useState<Record<string, RuntimeSession[]>>({});
  const [runtimeSessionBusy, setRuntimeSessionBusy] = useState<string | null>(null);
  const [runtimeSkills, setRuntimeSkills] = useState<Record<string, RuntimeSkill[]>>({});
  const [runtimeTools, setRuntimeTools] = useState<Record<string, RegisteredTool[]>>({});
  const [runtimeTasks, setRuntimeTasks] = useState<Record<string, RuntimeTask[]>>({});
  const [runtimeExecutionEvents, setRuntimeExecutionEvents] = useState<Record<string, RuntimeExecutionEvent[]>>({});
  const [runtimeExecutionEventErrors, setRuntimeExecutionEventErrors] = useState<Record<string, string>>({});
  const [runtimeExecutionTraceAvailable, setRuntimeExecutionTraceAvailable] = useState<Record<string, boolean>>({});
  const [runtimeSkillBySession, setRuntimeSkillBySession] = useState<Record<string, string>>({});
  const [runtimeToolBySession, setRuntimeToolBySession] = useState<Record<string, string>>({});
  const [runtimeInputsBySession, setRuntimeInputsBySession] = useState<Record<string, string>>({});
  const [runtimePlanJsonBySession, setRuntimePlanJsonBySession] = useState<Record<string, string>>({});
  const [runtimePlanIntentBySession, setRuntimePlanIntentBySession] = useState<Record<string, string>>({});
  const [runtimePlannedToolPlanIdBySession, setRuntimePlannedToolPlanIdBySession] = useState<Record<string, string>>({});
  const [runtimePlanExpiresAtBySession, setRuntimePlanExpiresAtBySession] = useState<Record<string, string>>({});
  const [runtimePlannerEvidenceBySession, setRuntimePlannerEvidenceBySession] = useState<Record<string, RuntimePlannerEvidence | null>>({});
  const [runtimePlannerStatus, setRuntimePlannerStatus] = useState<RuntimePlannerStatus>({ enabled: false, reason_code: "NOT_CHECKED" });
  const [runtimeTaskBusy, setRuntimeTaskBusy] = useState<string | null>(null);
  const [challengeAgentId, setChallengeAgentId] = useState("");
  const [challengeSkills, setChallengeSkills] = useState<ChallengeSkill[]>([]);
  const [challengeSkillId, setChallengeSkillId] = useState("");
  const [challengeTestKey, setChallengeTestKey] = useState("");
  const [challengeNonce, setChallengeNonce] = useState("");
  const [challengeReleaseReason, setChallengeReleaseReason] = useState("");
  const [challengeComparison, setChallengeComparison] = useState<Record<string, unknown> | null>(null);
  const [challengeRun, setChallengeRun] = useState<ChallengeRun | null>(null);
  const [challengeRuns, setChallengeRuns] = useState<ChallengeRun[]>([]);
  const [challengeBusy, setChallengeBusy] = useState(false);
  const [consentHistory, setConsentHistory] = useState<ConsentRecord[] | null>(null);
  const [consentLoading, setConsentLoading] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [authSessions, setAuthSessions] = useState<AuthSessionRecord[] | null>(null);
  const [authSessionsBusy, setAuthSessionsBusy] = useState(false);
  const [authSessionsError, setAuthSessionsError] = useState("");
  const [socialGraph, setSocialGraph] = useState<SocialGraph | null>(null);
  const [socialActivity, setSocialActivity] = useState<SocialActivityItem[]>([]);
  const [socialRecommendations, setSocialRecommendations] = useState<SocialRecommendation[]>([]);
  const [socialAgentRecommendations, setSocialAgentRecommendations] = useState<SocialAgentRecommendation[]>([]);
  const [socialAgentRecommendationsError, setSocialAgentRecommendationsError] = useState("");
  const [socialRecommendationsError, setSocialRecommendationsError] = useState("");
  const [socialLoading, setSocialLoading] = useState(false);
  const [targetUserId, setTargetUserId] = useState("");
  const [socialTargetType, setSocialTargetType] = useState<"human" | "agent">("human");
  const [socialActorAgentId, setSocialActorAgentId] = useState("");
  const [socialDiscoveryQuery, setSocialDiscoveryQuery] = useState("");
  const [socialDiscoveryUsers, setSocialDiscoveryUsers] = useState<DiscoveredSocialUser[]>([]);
  const [socialDiscoveryBusy, setSocialDiscoveryBusy] = useState(false);
  const [socialDiscoveryError, setSocialDiscoveryError] = useState("");
  const socialDiscoveryRequestSequence = useRef(0);
  const [interestKey, setInterestKey] = useState("");
  const [interestCatalog, setInterestCatalog] = useState<InterestCatalogItem[]>([]);
  const [interestPreference, setInterestPreference] = useState<"interested" | "not_interested">("interested");
  const [interestGraphSignals, setInterestGraphSignals] = useState<InterestGraphSignal[]>([]);
  const [passionInterestKey, setPassionInterestKey] = useState("");
  const [habitInterestKey, setHabitInterestKey] = useState("");
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false);
  const [spatialSceneKey, setSpatialSceneKey] = useState(""); const [spatialActiveKey, setSpatialActiveKey] = useState("");
  const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [retry, setRetry] = useState(0);
  const [pushRegistrationStatus, setPushRegistrationStatus] = useState("Memeriksa konfigurasi push…");
  const [pushRegistrationRetry, setPushRegistrationRetry] = useState(0);
  async function apiRequest(path: string, init: RequestInit = {}) {
    const headers: Record<string, string> = { Authorization: "Bearer " + session.access_token, Accept: "application/json" };
    if (!(init.body instanceof FormData)) headers["Content-Type"] = "application/json";
    Object.assign(headers, init.headers || {});
    const response = await fetch(apiBase + path, {
      ...init,
      headers,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Permintaan gagal (" + response.status + ").");
    return body;
  }

  // ENG-P18 presence: report foreground/background state; visibility to others is enforced by the API.
  useEffect(() => {
    let stopped = false;
    const beat = (status: "online" | "away") => {
      if (stopped) return;
      void fetch(apiBase + "/v1/presence/heartbeat", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ status, surface: "native" }) }).catch(() => undefined);
    };
    beat(AppState.currentState === "active" ? "online" : "away");
    const timer = setInterval(() => beat(AppState.currentState === "active" ? "online" : "away"), 45000);
    const subscription = AppState.addEventListener("change", (next) => beat(next === "active" ? "online" : "away"));
    return () => { stopped = true; clearInterval(timer); subscription.remove(); };
  }, [session.access_token]);

  async function openNativeStory(story: NativeStory) {
    setSelectedStoryId(story.id); setStoryReplyDraft("");
    if (story.owner_id === session.user.id || story.viewer_seen) return;
    setActiveStories(rows => rows.map(row => row.id === story.id ? { ...row, viewer_seen: true } : row));
    try { await apiRequest("/v1/stories/" + encodeURIComponent(story.id) + "/view", { method: "POST" }); } catch { /* view receipts are best-effort */ }
  }

  async function reactNativeStory(story: NativeStory, reaction: string) {
    const next = story.viewer_reaction === reaction ? null : reaction;
    try {
      if (next) await apiRequest("/v1/stories/" + encodeURIComponent(story.id) + "/reaction", { method: "PUT", body: JSON.stringify({ reaction: next }) });
      else await apiRequest("/v1/stories/" + encodeURIComponent(story.id) + "/reaction", { method: "DELETE" });
      setActiveStories(rows => rows.map(row => row.id === story.id ? { ...row, viewer_reaction: next } : row));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Reaksi Story gagal dikirim."); }
  }

  async function replyNativeStory(story: NativeStory) {
    const body = storyReplyDraft.trim();
    if (!body) return;
    try {
      await apiRequest("/v1/stories/" + encodeURIComponent(story.id) + "/replies", { method: "POST", body: JSON.stringify({ body }) });
      setStoryReplyDraft(""); setMessage("Balasan Story terkirim ke pemilik Story.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Balasan Story gagal dikirim."); }
  }

  async function loadNativeStoryActivity(storyId: string) {
    try { setStoryActivity(await apiRequest("/v1/stories/" + encodeURIComponent(storyId) + "/activity")); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Aktivitas Story tidak dapat dimuat."); }
  }

  useEffect(() => {
    let active = true;
    let registeredDeviceId: string | null = null;
    const responseListener = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as Record<string, unknown>;
      if (data.type === "community_invite_accepted") {
        setTab("communities");
        void loadCommunityWorkspace();
        return;
      }
      if (data.type === "feed_content" && typeof data.contentId === "string") {
        setTab("feed");
        setSelectedFeedContentId(data.contentId);
        setSelectedFeedItem(null);
        setSelectedFeedError("");
        return;
      }
      if (data.type !== "message" || typeof data.conversationId !== "string") return;
      setTab("messages");
      void (async () => {
        try {
          const result = await apiRequest("/v1/messages/conversations") as { items?: NativeConversation[] };
          const conversation = (result.items || []).find(item => item.id === data.conversationId);
          if (conversation) await openMessageConversation(conversation);
        } catch (cause) {
          setMessageError(cause instanceof Error ? cause.message : "Percakapan dari notifikasi tidak dapat dibuka.");
        }
      })();
    });

    void (async () => {
      const platform = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : null;
      if (!platform) {
        setPushRegistrationStatus("Push hanya tersedia pada build native Android/iOS.");
        return;
      }
      const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID
        || Constants.expoConfig?.extra?.eas?.projectId
        || Constants.easConfig?.projectId;
      if (!projectId) {
        setPushRegistrationStatus("Push belum aktif: EXPO_PUBLIC_EAS_PROJECT_ID belum dikonfigurasi.");
        return;
      }
      const preferenceResult = await apiRequest("/v1/notifications/preferences") as { preferences?: { push_enabled?: boolean } };
      if (preferenceResult.preferences?.push_enabled === false) {
        setPushRegistrationStatus("Push dinonaktifkan di preferensi notifikasi.");
        return;
      }
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) {
        setPushRegistrationStatus("Izin notifikasi belum diberikan pada perangkat ini.");
        return;
      }
      if (platform === "android") {
        await Notifications.setNotificationChannelAsync("default", {
          name: "Allpha",
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }
      const token = await Notifications.getExpoPushTokenAsync({ projectId });
      if (!active) return;
      const result = await apiRequest("/v1/notifications/devices", {
        method: "POST",
        body: JSON.stringify({ expo_push_token: token.data, platform }),
      }) as { device?: { id?: string } };
      const newDeviceId = result.device?.id || null;
      if (!active && newDeviceId) {
        void fetch(apiBase + "/v1/notifications/devices/" + encodeURIComponent(newDeviceId), {
          method: "DELETE", headers: { Authorization: "Bearer " + session.access_token },
        }).catch(() => undefined);
        return;
      }
      registeredDeviceId = newDeviceId;
      if (active) setPushRegistrationStatus("Token push perangkat berhasil didaftarkan.");
    })().catch(() => {
      if (active) setPushRegistrationStatus("Registrasi push belum berhasil; periksa build native dan konfigurasi provider.");
    });

    return () => {
      active = false;
      responseListener.remove();
      if (registeredDeviceId) {
        void fetch(apiBase + "/v1/notifications/devices/" + encodeURIComponent(registeredDeviceId), {
          method: "DELETE",
          headers: { Authorization: "Bearer " + session.access_token },
        }).catch(() => undefined);
      }
    };
  }, [session.access_token, pushRegistrationRetry]);

  useEffect(() => {
    if (!activeConversation || tab !== "messages" || !supabase) return;
    let stopped = false;
    let channel: any = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      if (stopped || !supabase) return;
      channel = supabase.channel("native-messages:" + activeConversation.id + ":" + createMessageId())
        .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: "conversation_id=eq." + activeConversation.id }, () => { void openMessageConversation(activeConversation); })
        .subscribe((status: string) => {
          if (stopped) return;
          setMessageRealtimeStatus(status.toLowerCase());
          if (status === "SUBSCRIBED") void openMessageConversation(activeConversation);
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => { if (channel && supabase) void supabase.removeChannel(channel); connect(); }, 2500);
          }
        });
    };
    connect();
    return () => { stopped = true; if (retryTimer) clearTimeout(retryTimer); if (channel && supabase) void supabase.removeChannel(channel); };
  }, [activeConversation?.id, tab, session]);
  async function loadMessageConversations() {
    setMessageBusy(true); setMessageError("");
    try { const result = await apiRequest("/v1/messages/conversations") as { items?: NativeConversation[] }; setMessageConversations(result.items ?? []); }
    catch (cause) { setMessageError(cause instanceof Error ? cause.message : "Percakapan gagal dimuat."); }
    finally { setMessageBusy(false); }
  }
  async function openMessageConversation(conversation: NativeConversation) {
    setActiveConversation(conversation); setMessageError("");
    try { const result = await apiRequest("/v1/messages/conversations/" + encodeURIComponent(conversation.id) + "/messages") as { items?: NativeMessage[] }; setConversationMessages(result.items ?? []); await apiRequest("/v1/messages/conversations/" + encodeURIComponent(conversation.id) + "/read", { method: "POST", body: "{}" }); }
    catch (cause) { setMessageError(cause instanceof Error ? cause.message : "Pesan gagal dimuat."); }
  }
  async function startMessageConversation() {
    if (!messageRecipient.trim()) return; setMessageBusy(true); setMessageError("");
    try { const result = await apiRequest("/v1/messages/conversations", { method: "POST", body: JSON.stringify({ recipient_user_id: messageRecipient.trim() }) }) as { conversation?: NativeConversation }; if (result.conversation) { setActiveConversation(result.conversation); setConversationMessages([]); } setMessageRecipient(""); await loadMessageConversations(); }
    catch (cause) { setMessageError(cause instanceof Error ? cause.message : "Percakapan gagal dibuat."); }
    finally { setMessageBusy(false); }
  }
  async function sendNativeMessage() {
    if (!activeConversation || !messageDraft.trim()) return; setMessageBusy(true); setMessageError(""); const clientMessageId = pendingNativeMessageId || createMessageId(); setPendingNativeMessageId(clientMessageId);
    try { const result = await apiRequest("/v1/messages/conversations/" + encodeURIComponent(activeConversation.id) + "/messages", { method: "POST", body: JSON.stringify({ body: messageDraft.trim(), client_message_id: clientMessageId }) }) as { message?: NativeMessage; agent_reply?: { status: string; message?: NativeMessage; error_code?: string } }; if (result.message) setConversationMessages(old => [...old.filter(item => item.id !== result.message!.id), result.message!]); if (result.agent_reply?.message) setConversationMessages(old => [...old.filter(item => item.id !== result.agent_reply!.message!.id), result.agent_reply!.message!]); if (result.agent_reply?.status === "unavailable") setMessageError("Pesan tersimpan, tetapi balasan Agent belum tersedia (" + result.agent_reply.error_code + ")."); setMessageDraft(""); setPendingNativeMessageId(null); await loadMessageConversations(); }
    catch (cause) { setMessageError(cause instanceof Error ? cause.message : "Pesan gagal dikirim."); }
    finally { setMessageBusy(false); }
  }
  async function loadMyContent(includeDeleted = false) {
    setContentBusy(true); setError(""); setMessage("");
    try { const result = await apiRequest("/v1/content/mine" + (includeDeleted ? "?include_deleted=true" : "")) as { items?: NativeContentItem[] }; setContentItems(result.items ?? []); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Konten tidak dapat dimuat."); }
    finally { setContentBusy(false); }
  }

  async function loadDiscoveryRecommendations() {
    setDiscoveryRecommendationsBusy(true); setDiscoveryRecommendationsError("");
    try {
      const result = await apiRequest("/v1/recommendations?limit=10") as { items?: NativeFeedItem[] };
      setDiscoveryRecommendations(result.items ?? []);
    } catch (cause) { setDiscoveryRecommendationsError(cause instanceof Error ? cause.message : "Rekomendasi belum dapat dimuat."); }
    finally { setDiscoveryRecommendationsBusy(false); }
  }
  async function loadDiscoveryTrends() {
    setDiscoveryTrendsBusy(true); setDiscoveryTrendsError("");
    try {
      const response = await fetch(apiBase + "/v1/trends?limit=10", { headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store" });
      const payload = await response.json() as { items?: {topic:string;content_count:number;example_content_id:string}[]; error?: {message?:string} };
      if (!response.ok) throw new Error(payload.error?.message || "Tren belum dapat dimuat.");
      setDiscoveryTrends(payload.items || []);
    } catch (cause) { setDiscoveryTrendsError(cause instanceof Error ? cause.message : "Tren belum dapat dimuat."); }
    finally { setDiscoveryTrendsBusy(false); }
  }
  async function runDiscoverySearch(value = discoveryQuery) {
    if (value.trim().length < 2) { setDiscoveryError("Masukkan minimal 2 karakter."); return; }
    setDiscoveryBusy(true); setDiscoveryError("");
    try {
      const response = await fetch(apiBase + "/v1/search?q=" + encodeURIComponent(value.trim()) + "&limit=30", { headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store" });
      const payload = await response.json() as { items?: {id:string;body:string;content_type:string;created_at:string;published_at?:string|null}[]; error?: {message?:string} };
      if (!response.ok) throw new Error(payload.error?.message || "Pencarian gagal.");
      setDiscoveryItems(payload.items || []);
    } catch (cause) { setDiscoveryError(cause instanceof Error ? cause.message : "Pencarian gagal."); setDiscoveryItems([]); }
    finally { setDiscoveryBusy(false); }
  }

  async function recordNativeFeedSignal(contentId: string, eventType: "impression" | "view", position: number) {
    if (!session) return;
    try {
      await apiRequest("/v1/feed/" + encodeURIComponent(contentId) + "/impression", {
        method: "POST",
        body: JSON.stringify({ impression_key: createMessageId(), event_type: eventType, feed_mode: feedMode, position, ranking_version: "feed-rank-v1" }),
      });
    } catch {
      // Telemetry must not block native feed rendering or navigation.
    }
  }

  async function submitNativeFeedFeedback(item: NativeFeedItem, feedbackType: "not_interested" | "hide_creator") {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/feedback", { method: "POST", body: JSON.stringify({ feedback_type: feedbackType }) });
      setFeedItems(current => current.filter(row => row.id !== item.id && (feedbackType !== "hide_creator" || row.owner_id !== item.owner_id)));
      setMessage(feedbackType === "hide_creator" ? "Kreator disembunyikan dari Feed Anda." : "Preferensi tidak tertarik disimpan.");
      await loadNativeFeed(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Preferensi Feed gagal disimpan."); }
    finally { setFeedBusy(false); }
  }

  async function loadNativeFeed(reset = true) {
    setFeedBusy(true); setError("");
    try {
      const params = new URLSearchParams({ mode: feedMode, limit: "10" });
      if (!reset && feedCursor) params.set("cursor", feedCursor);
      const result = await apiRequest("/v1/feed?" + params.toString()) as { items?: NativeFeedItem[]; next_cursor?: string | null; mode?: "for_you" | "recent" | "following"; personalization_enabled?: boolean };
      const receivedItems = result.items ?? [];
      setFeedItems(current => reset ? receivedItems : [...current, ...receivedItems]);
      if (receivedItems.length) void Promise.all(receivedItems.map((item, index) => recordNativeFeedSignal(item.id, "impression", reset ? index : feedItems.length + index)));
      setFeedCursor(result.next_cursor ?? null);
      if (result.mode) setFeedMode(result.mode);
      if (typeof result.personalization_enabled === "boolean") setFeedPersonalization(result.personalization_enabled);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Feed tidak dapat dimuat."); }
    finally { setFeedBusy(false); }
  }
  useEffect(() => { setSelectedFeedContentId(initialContentId ?? null); }, [initialContentId]);

  useEffect(() => {
    let active = true;
    if (!selectedFeedContentId) {
      setSelectedFeedItem(null);
      setSelectedFeedError("");
      setSelectedFeedLoading(false);
      return () => { active = false; };
    }
    setSelectedFeedItem(null);
    setSelectedFeedError("");
    setSelectedFeedLoading(true);
    void apiRequest("/v1/feed/item/" + encodeURIComponent(selectedFeedContentId)).then((payload: { item?: NativeFeedItem }) => {
      if (!active) return;
      if (!payload.item || payload.item.id !== selectedFeedContentId) throw new Error("Konten tidak tersedia atau tidak dapat diakses.");
      setSelectedFeedItem(payload.item);
    }).catch((cause) => {
      if (active) setSelectedFeedError(cause instanceof Error ? cause.message : "Konten tidak tersedia atau tidak dapat diakses.");
    }).finally(() => { if (active) setSelectedFeedLoading(false); });
    return () => { active = false; };
  }, [selectedFeedContentId, session.access_token]);

  async function loadNativeReels(reset = true) {
    setReelsBusy(true); setError(""); setMessage("");
    try {
      const params = new URLSearchParams({ mode: "recent", limit: "20" });
      if (!reset && reelsCursor) params.set("cursor", reelsCursor);
      const result = await apiRequest("/v1/reels?" + params.toString()) as { items?: NativeFeedItem[]; next_cursor?: string | null };
      setReelsItems(current => reset ? (result.items ?? []) : [...current, ...(result.items ?? [])]);
      setReelsCursor(result.next_cursor ?? null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Reels tidak dapat dimuat."); }
    finally { setReelsBusy(false); }
  }
  useEffect(() => { setSelectedStoryId(initialStoryId ?? null); }, [initialStoryId]);

  async function loadNativeStories() {
    setStoryBusy(true); setError(""); setMessage("");
    try {
      const [mine, active] = await Promise.all([
        apiRequest("/v1/stories/mine?limit=50") as Promise<{ items?: NativeStory[] }>,
        apiRequest("/v1/stories?limit=30") as Promise<{ items?: NativeStory[] }>,
      ]);
      setStoryItems(mine.items ?? []); setActiveStories(active.items ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Stories tidak dapat dimuat."); }
    finally { setStoryBusy(false); }
  }
  async function chooseStoryMedia() {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"], copyToCacheDirectory: true, multiple: false });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!asset.mimeType || !["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"].includes(asset.mimeType)) throw new Error("Story mendukung JPG, PNG, WebP, MP4, dan WebM.");
      const max = asset.mimeType.startsWith("video/") ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
      if (asset.size && asset.size > max) throw new Error("Ukuran media melampaui batas.");
      setStoryFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size });
      setStoryUploadId(createClientUuid()); setStoryUploadProgress(0);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pemilihan media Story gagal."); }
  }
  async function createNativeStory() {
    if (!storyBody.trim() && !storyFile && !storyDraftId) { setError("Isi teks atau pilih gambar/video terlebih dahulu."); return; }
    setStoryBusy(true); setError(""); setMessage(""); setStoryUploadProgress(0);
    try {
      let contentId = storyDraftId;
      if (!contentId) {
        const created = await apiRequest("/v1/stories", { method: "POST", body: JSON.stringify({ body: storyBody.trim(), visibility: storyVisibility, expires_after_hours: storyTtl }) }) as { item: NativeStory };
        contentId = created.item.id;
        setStoryDraftId(contentId);
      } else {
        const mine = await apiRequest("/v1/stories/mine?limit=50") as { items?: NativeStory[] };
        const current = mine.items?.find(item => item.id === contentId);
        if (!current || !["draft", "failed"].includes(current.status)) {
          throw new Error("Draft Story tidak lagi dapat diedit. Muat ulang Stories sebelum membuat draft baru.");
        }
        if (current.body !== storyBody.trim() || current.visibility !== storyVisibility) {
          await apiRequest("/v1/content/" + encodeURIComponent(contentId), {
            method: "PATCH",
            body: JSON.stringify({ body: storyBody.trim(), visibility: storyVisibility, expected_version: current.version }),
          });
        }
      }
      if (storyFile) {
        const mediaId = storyUploadId || createClientUuid();
        setStoryUploadId(mediaId);
        const file = new ExpoFile(storyFile.uri);
        if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error("Ukuran file media tidak dapat dibaca.");
        if (!storyFile.mimeType) throw new Error("Tipe MIME file Story tidak dapat ditentukan.");
        await uploadNativeFileWithProvider(
          file, contentId, mediaId, storyFile.name, storyFile.mimeType, supabaseKey, apiRequest,
          setStoryUploadProgress, "allpha:story:tus",
        );
        await SecureStore.deleteItemAsync("allpha:story:tus:" + mediaId);
        setStoryUploadedMediaIds(current => current.includes(mediaId) ? current : [...current, mediaId]);

        // Poll the upload IDs owned by this draft directly. Story listing intentionally
        // omits processing media from its display projection, so it is not a status source.
        const mediaIds = Array.from(new Set([...storyUploadedMediaIds, mediaId]));
        let allReady = false;
        for (let attempt = 0; attempt < 30; attempt += 1) {
          let pending = false;
          for (const id of mediaIds) {
            const status = await apiRequest("/v1/media/" + encodeURIComponent(id)) as {
              item?: { status?: string; scan_status?: string; processed_at?: string | null };
            };
            if (status.item?.status === "failed" || status.item?.status === "deleted" || status.item?.scan_status === "rejected") {
              throw new Error("Media Story gagal melewati pemindaian atau pemrosesan. Draft tetap tersimpan.");
            }
            if (status.item?.status !== "ready" || status.item.scan_status !== "clean" || !status.item.processed_at) pending = true;
          }
          if (!pending) { allReady = true; break; }
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
        if (!allReady) throw new Error("Media Story masih diproses. Draft tersimpan; coba kirim kembali setelah pemindaian dan derivative selesai.");
      }
      const result = await apiRequest("/v1/content/" + encodeURIComponent(contentId) + "/publish", { method: "POST" }) as { message?: string };
      setStoryBody(""); setStoryFile(null); setStoryDraftId(""); setStoryUploadId(""); setStoryUploadedMediaIds([]); setStoryUploadProgress(0);
      setMessage(result.message || "Story dikirim untuk moderasi.");
      await loadNativeStories();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Story tidak dapat disimpan."); }
    finally { setStoryBusy(false); }
  }
  async function archiveNativeStory(story: NativeStory) {
    setStoryBusy(true); setError(""); setMessage("");
    try { await apiRequest("/v1/stories/" + encodeURIComponent(story.id), { method: "DELETE" }); setMessage("Story diarsipkan."); await loadNativeStories(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Story tidak dapat diarsipkan."); }
    finally { setStoryBusy(false); }
  }

  async function saveNativeFeedPreferences(enabled: boolean, mode: "for_you" | "recent") {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/feed/preferences", { method: "PUT", body: JSON.stringify({ personalization_enabled: enabled, ranking_mode: mode }) });
      setFeedPersonalization(enabled); setFeedMode(mode); setMessage("Preferensi feed disimpan.");
      const result = await apiRequest("/v1/feed?mode=" + mode + "&limit=10") as { items?: NativeFeedItem[]; next_cursor?: string | null; mode?: "for_you" | "recent" };
      setFeedItems(result.items ?? []); setFeedCursor(result.next_cursor ?? null); if (result.mode) setFeedMode(result.mode);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Preferensi feed gagal disimpan."); }
    finally { setFeedBusy(false); }
  }
  async function selectNativeFeedMode(mode: "for_you" | "recent" | "following") {
    if (mode !== "following") {
      await saveNativeFeedPreferences(feedPersonalization, mode);
      return;
    }
    setFeedBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/feed?mode=following&limit=10") as {
        items?: NativeFeedItem[]; next_cursor?: string | null; mode?: "for_you" | "recent" | "following";
        personalization_enabled?: boolean;
      };
      setFeedItems(result.items ?? []);
      setFeedCursor(result.next_cursor ?? null);
      setFeedMode("following");
      if (typeof result.personalization_enabled === "boolean") setFeedPersonalization(result.personalization_enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Feed Mengikuti tidak dapat dimuat.");
    } finally { setFeedBusy(false); }
  }

  async function toggleNativeFeedPersonalization(enabled: boolean) {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      const rankingMode = feedMode === "recent" ? "recent" : "for_you";
      await apiRequest("/v1/feed/preferences", {
        method: "PUT",
        body: JSON.stringify({ personalization_enabled: enabled, ranking_mode: rankingMode }),
      });
      setFeedPersonalization(enabled);
      setMessage("Preferensi personalisasi disimpan.");
      await loadNativeFeed(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preferensi personalisasi gagal disimpan.");
    } finally { setFeedBusy(false); }
  }

  async function nativeFeedAction(item: NativeFeedItem, action: "like" | "save" | "report", reportReason: "spam" | "harassment" | "privacy" | "misinformation" | "other" = "other") {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      if (action === "like") await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/reaction", { method: item.viewer_reaction ? "DELETE" : "PUT", body: item.viewer_reaction ? undefined : JSON.stringify({ reaction: "like" }) });
      else if (action === "save") await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/save", { method: item.saved ? "DELETE" : "PUT" });
      else { await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/report", { method: "POST", body: JSON.stringify({ reason: reportReason }) }); setMessage("Laporan dikirim untuk ditinjau."); }
      if (action !== "report") await loadNativeFeed(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Interaksi feed gagal."); }
    finally { setFeedBusy(false); }
  }
  async function createNativeRepost(item: NativeFeedItem, shareTarget: "repost" | "quote", quoteBody?: string) {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/share", {
        method: "POST",
        body: JSON.stringify({ share_target: shareTarget, ...(shareTarget === "quote" ? { quote_body: quoteBody } : {}) }),
      });
      setFeedQuoteTarget(null); setFeedQuoteDraft("");
      setMessage(shareTarget === "repost" ? "Postingan berhasil di-repost." : "Kutipan berhasil diterbitkan.");
      await loadNativeFeed(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Repost/kutipan gagal disimpan."); }
    finally { setFeedBusy(false); }
  }
  async function shareNativeContent(item: NativeFeedItem) {
    setFeedBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/share", {
        method: "POST", body: JSON.stringify({ share_target: "native_share" }),
      }) as { share_url: string };
      await Share.share({ message: result.share_url, url: result.share_url });
      setMessage("Tautan berbagi disiapkan.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Berbagi konten gagal."); }
    finally { setFeedBusy(false); }
  }
  function chooseNativeReportReason(item: NativeFeedItem) {
    Alert.alert("Laporkan konten", "Pilih alasan laporan", [
      { text: "Spam", onPress: () => void nativeFeedAction(item, "report", "spam") },
      { text: "Pelecehan", onPress: () => void nativeFeedAction(item, "report", "harassment") },
      { text: "Privasi", onPress: () => void nativeFeedAction(item, "report", "privacy") },
      { text: "Misinformasi", onPress: () => void nativeFeedAction(item, "report", "misinformation") },
      { text: "Lainnya", onPress: () => void nativeFeedAction(item, "report", "other") },
      { text: "Batal", style: "cancel" },
    ]);
  }
  async function submitNativeFeedComment(item: NativeFeedItem, parentCommentId?: string) {
    const body = (feedCommentDrafts[item.id] || "").trim(); if (!body) return;
    setFeedBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/comments", { method: "POST", body: JSON.stringify({ body, ...(parentCommentId ? { parent_comment_id: parentCommentId } : {}) }) });
      setFeedCommentDrafts(current => ({ ...current, [item.id]: "" }));
      setFeedReplyTargets(current => ({ ...current, [item.id]: "" })); setMessage(parentCommentId ? "Balasan dikirim." : "Komentar dikirim.");
      await loadNativeFeed(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Komentar gagal dikirim."); }
    finally { setFeedBusy(false); }
  }

  async function toggleNativeComments(item: NativeFeedItem) {
    const opening = !feedCommentsOpen[item.id];
    setFeedCommentsOpen(current => ({ ...current, [item.id]: opening }));
    if (!opening || feedComments[item.id]) return;
    setFeedBusy(true); setError("");
    try {
      const result = await apiRequest("/v1/feed/" + encodeURIComponent(item.id) + "/comments") as { items?: NativeFeedComment[] };
      setFeedComments(current => ({ ...current, [item.id]: result.items ?? [] }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Komentar tidak dapat dimuat."); }
    finally { setFeedBusy(false); }
  }
  async function chooseContentMedia() {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/wav", "audio/webm"], copyToCacheDirectory: true, multiple: false });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const allowed = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/wav", "audio/webm"];
      if (!asset.mimeType || !allowed.includes(asset.mimeType)) throw new Error("Format media harus JPG, PNG, WebP, MP4, WebM, MP3, M4A, AAC, OGG, WAV, atau audio WebM.");
      const max = asset.mimeType.startsWith("video/") || asset.mimeType.startsWith("audio/") ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
      if (asset.size && asset.size > max) throw new Error("Ukuran file melampaui batas format media.");
      setContentFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size });
      setContentUploadId(createClientUuid());
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pemilihan media gagal."); }
  }
  async function createNativeContentDraft() {
    if (!contentBody.trim() && !contentFile && !contentDraftId) { setError("Isi teks atau pilih media terlebih dahulu."); return; }
    setContentBusy(true); setError(""); setMessage("");
    try {
      let contentId = contentDraftId;
      if (!contentId) {
        const contentType = contentFile ? (contentFile.mimeType?.startsWith("video/") ? "video" : contentFile.mimeType?.startsWith("audio/") ? "audio" : "image") : "text";
        const created = await apiRequest("/v1/content", { method: "POST", body: JSON.stringify({ body: contentBody.trim(), visibility: contentVisibility, content_type: contentType }) }) as { item: NativeContentItem };
        contentId = created.item.id;
        setContentDraftId(contentId);
        setContentItems(current => [created.item, ...current.filter(item => item.id !== created.item.id)]);
      } else if (contentBody.trim()) {
        const currentDraft = contentItems.find(item => item.id === contentId);
        if (!currentDraft) throw new Error("Versi draft tidak tersedia. Muat ulang daftar konten sebelum menyimpan.");
        await apiRequest("/v1/content/" + encodeURIComponent(contentId), {
          method: "PATCH",
          body: JSON.stringify({ body: contentBody.trim(), visibility: contentVisibility, expected_version: currentDraft.version }),
        });
      }
      if (contentFile) {
        const mediaId = contentUploadId || createClientUuid();
        setContentUploadId(mediaId);
        const file = new ExpoFile(contentFile.uri);
        if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error("Ukuran file media tidak dapat dibaca.");
        if (!contentFile.mimeType) throw new Error("Tipe MIME file konten tidak dapat ditentukan.");
        await uploadNativeFileWithProvider(
          file, contentId, mediaId, contentFile.name, contentFile.mimeType, supabaseKey, apiRequest,
          setContentUploadProgress, "allpha:content:tus",
        );
        await SecureStore.deleteItemAsync("allpha:content:tus:" + mediaId);
      }
      const result = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] };
      setContentItems(result.items ?? []);
      setContentBody(""); setContentFile(null); setContentUploadId(""); setContentUploadProgress(0); setContentDraftId(null);
      setMessage("Draft konten tersimpan melalui FastAPI.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Draft gagal disimpan.");
      try { const result = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] }; setContentItems(result.items ?? []); } catch {}
    } finally { setContentBusy(false); }
  }
  async function submitNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try { const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id) + "/publish", { method: "POST" }) as { message?: string }; setMessage(result.message || "Konten dikirim untuk moderasi."); const data = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] }; setContentItems(data.items ?? []); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Pengiriman konten gagal."); }
    finally { setContentBusy(false); }
  }
  async function retryNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id) + "/retry", { method: "POST" }) as { message?: string };
      setMessage(result.message || "Draft dipulihkan; periksa kembali sebelum mengirim.");
      const data = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] };
      setContentItems(data.items ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pemulihan draft gagal.");
    } finally { setContentBusy(false); }
  }
  async function archiveNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id) + "/archive", { method: "POST" }) as { message?: string };
      setMessage(result.message || "Konten diarsipkan.");
      const data = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] };
      setContentItems(data.items ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Arsip konten gagal."); }
    finally { setContentBusy(false); }
  }
  function confirmArchiveNativeContent(item: NativeContentItem) {
    Alert.alert("Arsipkan konten", "Konten tidak lagi tampil di Feed publik. Media privat tetap tersimpan.", [
      { text: "Batal", style: "cancel" },
      { text: "Arsipkan", style: "destructive", onPress: () => void archiveNativeContent(item) },
    ]);
  }
  async function restoreNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id) + "/restore", { method: "POST" }) as { message?: string };
      setMessage(result.message || "Konten dipulihkan.");
      await loadMyContent(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pemulihan konten gagal."); }
    finally { setContentBusy(false); }
  }
  async function deleteNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id), { method: "DELETE" }) as { message?: string };
      setMessage(result.message || "Konten dihapus dari akun.");
      const data = await apiRequest("/v1/content/mine") as { items?: NativeContentItem[] };
      setContentItems(data.items ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Penghapusan konten gagal."); }
    finally { setContentBusy(false); }
  }
  function confirmDeleteNativeContent(item: NativeContentItem) {
    Alert.alert("Hapus konten", "Konten akan dihapus dari akun. Media privat tidak dihapus otomatis.", [
      { text: "Batal", style: "cancel" },
      { text: "Hapus", style: "destructive", onPress: () => void deleteNativeContent(item) },
    ]);
  }
  async function previewNativeContent(item: NativeContentItem) {
    setContentBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/content/" + encodeURIComponent(item.id) + "/preview") as { media?: { preview_url?: string | null }[] };
      const url = result.media?.find(media => media.preview_url)?.preview_url;
      if (url) await Linking.openURL(url); else setMessage(item.body || "Konten ini belum memiliki media untuk pratinjau.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pratinjau gagal dimuat."); }
    finally { setContentBusy(false); }
  }
  async function loadRuntimeCatalog(agentId: string) {
    const [skillsBody, toolsBody] = await Promise.all([
      apiRequest("/v1/agents/" + encodeURIComponent(agentId) + "/skills"),
      apiRequest("/v1/tools"),
    ]) as [{ items?: RuntimeSkill[] }, { items?: RegisteredTool[] }];
    setRuntimeSkills(current => ({ ...current, [agentId]: skillsBody.items ?? [] }));
    setRuntimeTools(current => ({ ...current, [agentId]: (toolsBody.items ?? []).filter(tool => tool.executable) }));
  }
  async function loadRuntimeTaskEvents(taskId: string) {
    try {
      const body = await apiRequest("/v1/agent-runtime/tasks/" + encodeURIComponent(taskId) + "/events") as { items?: RuntimeExecutionEvent[]; trace_available?: boolean };
      setRuntimeExecutionEvents(current => ({ ...current, [taskId]: body.items ?? [] }));
      setRuntimeExecutionTraceAvailable(current => ({ ...current, [taskId]: body.trace_available === true }));
      setRuntimeExecutionEventErrors(current => ({ ...current, [taskId]: "" }));
    } catch (cause) {
      setRuntimeExecutionEventErrors(current => ({
        ...current,
        [taskId]: cause instanceof Error ? cause.message : "Execution trace belum tersedia.",
      }));
    }
  }
  async function loadRuntimeSessionTasks(sessionId: string) {
    const body = await apiRequest("/v1/agent-runtime/sessions/" + encodeURIComponent(sessionId)) as { tasks?: RuntimeTask[] };
    const tasks = body.tasks ?? [];
    setRuntimeTasks(current => ({ ...current, [sessionId]: tasks }));
  }
  async function loadRuntimePlannerStatus() {
    try {
      const body = await apiRequest("/v1/agent-runtime/planner/status") as RuntimePlannerStatus;
      setRuntimePlannerStatus(body);
    } catch {
      setRuntimePlannerStatus({ enabled: false, reason_code: "PLANNER_STATUS_UNAVAILABLE" });
    }
  }
  async function loadRuntimeSessions(agentId: string) {
    setRuntimeSessionBusy(agentId); setError("");
    try {
      const body = await apiRequest("/v1/agent-runtime/sessions?limit=100") as { items?: RuntimeSession[] };
      const items = (body.items ?? []).filter(item => item.agent_id === agentId);
      setRuntimeSessions(current => ({ ...current, [agentId]: items }));
      await loadRuntimeCatalog(agentId);
      await loadRuntimePlannerStatus();
      await Promise.all(items.map(item => loadRuntimeSessionTasks(item.id)));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sesi runtime tidak dapat dimuat."); }
    finally { setRuntimeSessionBusy(null); }
  }
  async function createRuntimeSession(agent: AgentIdentity) {
    setRuntimeSessionBusy(agent.id); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/agent-runtime/sessions", {
        method: "POST", body: JSON.stringify({ agent_id: agent.id, title: "Percakapan " + agent.display_name }),
      }) as { session: RuntimeSession };
      setRuntimeSessions(current => ({ ...current, [agent.id]: [body.session, ...(current[agent.id] ?? []).filter(item => item.id !== body.session.id)] }));
      setRuntimeTasks(current => ({ ...current, [body.session.id]: [] }));
      await loadRuntimeCatalog(agent.id);
      await loadRuntimePlannerStatus();
      setMessage("Sesi runtime tersimpan melalui FastAPI. Pilih Skill terpublikasi untuk membuat task.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sesi runtime tidak dapat dibuat."); }
    finally { setRuntimeSessionBusy(null); }
  }
  async function createRuntimeTask(item: RuntimeSession) {
    const skillId = runtimeSkillBySession[item.id];
    const toolKey = runtimeToolBySession[item.id];
    const selectedSkill = (runtimeSkills[item.agent_id] || []).find(skill => skill.id === skillId);
    const plannedId = runtimePlannedToolPlanIdBySession[item.id];
    const planText = (runtimePlanJsonBySession[item.id] || "").trim();
    if (!skillId || (!plannedId && !planText && !toolKey)) {
      setError("Pilih Skill dan tool, atau susun rencana multi-step.");
      return;
    }
    setRuntimeTaskBusy(item.id); setError(""); setMessage("");
    try {
      const idempotencyKey = "native-" + createClientUuid();
      let command: Record<string, unknown>;
      if (plannedId || planText) {
        let parsedPlan: unknown;
        try {
          parsedPlan = JSON.parse(planText);
        } catch (cause) {
          throw new Error(cause instanceof Error ? cause.message : "JSON tool plan tidak valid.");
        }
        if (!Array.isArray(parsedPlan) || parsedPlan.length < 1 || parsedPlan.length > 5) {
          throw new Error("Rencana harus berisi 1 sampai 5 langkah.");
        }
        const allowed = new Set(selectedSkill?.tool_dependencies ?? []);
        const seen = new Set<string>();
        for (const step of parsedPlan) {
          if (!step || typeof step !== "object" || Array.isArray(step)) throw new Error("Setiap langkah harus berupa object.");
          const value = step as Record<string, unknown>;
          if (typeof value.step_id !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value.step_id) ||
              seen.has(value.step_id) || typeof value.tool_key !== "string" || !allowed.has(value.tool_key)) {
            throw new Error("Setiap step_id harus unik dan tool harus tercantum pada Skill terpilih.");
          }
          if (value.inputs !== undefined && (!value.inputs || typeof value.inputs !== "object" || Array.isArray(value.inputs))) {
            throw new Error("inputs setiap langkah harus berupa object.");
          }
          if (value.bindings !== undefined && (!value.bindings || typeof value.bindings !== "object" || Array.isArray(value.bindings))) {
            throw new Error("bindings setiap langkah harus berupa object.");
          }
          seen.add(value.step_id);
        }
        const maxCalls = Math.min(5, Number(selectedSkill?.budget_limits?.max_tool_calls ?? parsedPlan.length));
        const maxRuntime = Math.min(30, Number(selectedSkill?.budget_limits?.max_runtime_seconds ?? 30));
        if (maxCalls < parsedPlan.length) throw new Error("Budget Skill belum mengizinkan jumlah langkah pada rencana.");
        command = {
          session_id: item.id,
          skill_id: skillId,
          idempotency_key: idempotencyKey,
          budget_limits: { max_tool_calls: maxCalls, max_runtime_seconds: maxRuntime },
          ...(plannedId ? { tool_plan_id: plannedId } : { tool_plan: parsedPlan }),
        };
      } else {
        let inputs: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(runtimeInputsBySession[item.id] || "{}");
          if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("Input task harus berupa objek JSON.");
          inputs = parsed as Record<string, unknown>;
        } catch (cause) { throw new Error(cause instanceof Error ? cause.message : "Input JSON tidak valid."); }
        command = { session_id: item.id, skill_id: skillId, tool_key: toolKey, inputs, idempotency_key: idempotencyKey };
      }
      const body = await apiRequest("/v1/agent-runtime/tasks", {
        method: "POST", body: JSON.stringify(command),
      }) as { task: RuntimeTask; idempotent_replay?: boolean };
      setRuntimeTasks(current => ({ ...current, [item.id]: [body.task, ...(current[item.id] ?? []).filter(task => task.id !== body.task.id)] }));
      await loadRuntimeTaskEvents(body.task.id);
      setRuntimeInputsBySession(current => ({ ...current, [item.id]: "{}" }));
      setRuntimePlanJsonBySession(current => ({ ...current, [item.id]: "" }));
      setRuntimePlannedToolPlanIdBySession(current => ({ ...current, [item.id]: "" }));
      setRuntimePlanExpiresAtBySession(current => ({ ...current, [item.id]: "" }));
      setRuntimePlannerEvidenceBySession(current => ({ ...current, [item.id]: null }));
      setMessage(body.idempotent_replay ? "Task sudah pernah diterima; status dipulihkan." : "Task tersimpan melalui API. Setiap langkah menggunakan checkpoint dan policy runtime yang disetujui.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Task tidak dapat dibuat."); }
    finally { setRuntimeTaskBusy(null); }
  }

  async function planRuntimeTask(item: RuntimeSession) {
    const skillId = runtimeSkillBySession[item.id];
    const intent = (runtimePlanIntentBySession[item.id] || "").trim();
    if (!skillId || !intent || !runtimePlannerStatus.enabled || runtimeTaskBusy) return;
    setRuntimeTaskBusy(item.id); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/agent-runtime/tasks/plan", {
        method: "POST",
        body: JSON.stringify({
          session_id: item.id,
          skill_id: skillId,
          intent,
          idempotency_key: "native-plan-" + createClientUuid(),
        }),
      }) as { plan_id?: string; tool_plan?: unknown[]; expires_at?: string; planner_evidence?: RuntimePlannerEvidence };
      if (typeof body.plan_id !== "string" || !Array.isArray(body.tool_plan)) {
        throw new Error("Model Router tidak mengembalikan rencana durable yang valid.");
      }
      setRuntimePlannedToolPlanIdBySession(current => ({ ...current, [item.id]: body.plan_id! }));
      setRuntimePlanJsonBySession(current => ({ ...current, [item.id]: JSON.stringify(body.tool_plan, null, 2) }));
      setRuntimePlanExpiresAtBySession(current => ({ ...current, [item.id]: body.expires_at || "" }));
      setRuntimePlannerEvidenceBySession(current => ({ ...current, [item.id]: body.planner_evidence || null }));
      setMessage("Rencana AI tersimpan. Tinjau seluruh langkah sebelum membuat task.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "AI tool planner tidak dapat membuat rencana."); }
    finally { setRuntimeTaskBusy(null); }
  }
  async function runtimeTaskAction(item: RuntimeSession, task: RuntimeTask, action: "execute" | "cancel" | "recover") {
    setRuntimeTaskBusy(task.id); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/agent-runtime/tasks/" + encodeURIComponent(task.id) + "/" + action, { method: "POST", body: "{}" }) as { task: RuntimeTask };
      setRuntimeTasks(current => ({ ...current, [item.id]: (current[item.id] ?? []).map(value => value.id === task.id ? body.task : value) }));
      await loadRuntimeTaskEvents(task.id);
      setMessage(action === "execute" ? "Permintaan eksekusi diproses oleh API." : action === "cancel" ? "Permintaan pembatalan diproses oleh API." : "Status dipulihkan tanpa replay otomatis.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Operasi task gagal."); }
    finally { setRuntimeTaskBusy(null); }
  }
  async function loadChallengeCatalog(agentId: string) {
    setChallengeAgentId(agentId); setChallengeSkillId(""); setChallengeTestKey(""); setChallengeRun(null); setChallengeNonce("");
    try {
      const body = await apiRequest("/v1/skill-challenges/catalog?agent_id=" + encodeURIComponent(agentId)) as { items?: ChallengeSkill[] };
      setChallengeSkills(body.items ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Skill challenge tidak dapat dimuat."); }
  }
  async function loadChallengeRuns() {
    const body = await apiRequest("/v1/skill-challenges/runs?limit=50") as { items?: ChallengeRun[] };
    setChallengeRuns(body.items ?? []);
  }
  async function issueNativeChallenge() {
    if (!challengeAgentId || !challengeSkillId || !challengeTestKey) { setError("Pilih Agent, Skill, dan test case."); return; }
    setChallengeBusy(true); setError(""); setMessage(""); setChallengeNonce(""); setChallengeRun(null); setChallengeComparison(null); setChallengeReleaseReason("");
    try {
      const body = await apiRequest("/v1/skill-challenges/runs", { method: "POST", body: JSON.stringify({
        agent_id: challengeAgentId, skill_id: challengeSkillId, test_key: challengeTestKey === "__hidden__" ? null : challengeTestKey,
        idempotency_key: "native-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12)
      }) }) as { run: ChallengeRun; nonce?: string };
      setChallengeRun(body.run); setChallengeNonce(body.nonce ?? "");
      setMessage(body.nonce ? "Challenge diterbitkan. Jalankan Skill melalui runtime sebelum nonce kedaluwarsa." : "Run lama ditemukan tanpa nonce. Terbitkan run baru untuk menghindari replay.");
      await loadChallengeRuns();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Challenge tidak dapat diterbitkan."); }
    finally { setChallengeBusy(false); }
  }
  async function submitNativeChallenge() {
    if (!challengeRun || !challengeNonce) return;
    setChallengeBusy(true); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/skill-challenges/runs/" + encodeURIComponent(challengeRun.id) + "/execute", {
        method: "POST", body: JSON.stringify({ nonce: challengeNonce })
      }) as { run: ChallengeRun; achievement?: { key: string; status: string } | null; reward?: { status: string; reason: string } };
      setChallengeRun(body.run); setChallengeNonce("");
      setMessage(body.run.status === "passed" ? "Skill dieksekusi melalui Agent Runtime dan Model Router; bukti runtime tersimpan. Reward finansial mengikuti kebijakan kanonis." : "Eksekusi Skill selesai dan bukti runtime tersimpan.");
      await loadChallengeRuns();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Eksekusi Skill gagal."); }
    finally { setChallengeBusy(false); }
  }
  async function compareNativeChallenge() {
    if (!challengeRun) return;
    setChallengeBusy(true); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/skill-challenges/runs/" + encodeURIComponent(challengeRun.id) + "/comparison") as { comparison?: Record<string, unknown> };
      setChallengeComparison(body.comparison ?? null);
      setChallengeRun({ ...challengeRun, previous_version_comparison: body.comparison ?? null });
      setMessage("Perbandingan versi tersimpan. Keputusan tetap milik pemilik Agent.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Perbandingan versi gagal."); }
    finally { setChallengeBusy(false); }
  }

  async function decideNativeChallenge(decision: "release" | "hold") {
    if (!challengeRun || challengeReleaseReason.trim().length < 8) return;
    setChallengeBusy(true); setError(""); setMessage("");
    try {
      const body = await apiRequest("/v1/skill-challenges/runs/" + encodeURIComponent(challengeRun.id) + "/release-decision", {
        method: "POST", body: JSON.stringify({ decision, reason: challengeReleaseReason.trim() })
      }) as { run: ChallengeRun };
      setChallengeRun(body.run);
      setMessage(decision === "release" ? "Keputusan release tercatat; Skill belum dipublikasikan otomatis." : "Keputusan hold tercatat.");
      await loadChallengeRuns();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Keputusan pemilik gagal disimpan."); }
    finally { setChallengeBusy(false); }
  }
  useEffect(() => {
    let active = true; setLoading(true); setError("");
    Promise.all([apiRequest("/v1/me"), apiRequest("/v1/me/settings")])
      .then(([identity, preferences]) => {
        if (active) { setProfile(identity.profile || null); setSettings(preferences.settings ? { ...preferences.settings, privacy_settings: { discoverable_by_username: preferences.settings.privacy_settings?.discoverable_by_username === true, allow_interest_matching: preferences.settings.privacy_settings?.allow_interest_matching === true, show_presence: preferences.settings.privacy_settings?.show_presence === true } } : null); }
      }).catch(e => { if (active) setError(e instanceof Error ? e.message : "Koneksi gagal."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session.access_token, retry]);
  async function loadConsentHistory() {
    setConsentLoading(true); setConsentError("");
    try {
      const payload = await apiRequest("/v1/me/consents") as { items?: ConsentRecord[] };
      setConsentHistory(Array.isArray(payload.items) ? payload.items : []);
    } catch (cause) {
      setConsentError(cause instanceof Error ? cause.message : "Riwayat persetujuan tidak dapat dimuat.");
    } finally { setConsentLoading(false); }
  }
  async function loadAuthSessions() {
    setAuthSessionsBusy(true); setAuthSessionsError("");
    try {
      const payload = await apiRequest("/v1/me/sessions") as { items?: AuthSessionRecord[] };
      setAuthSessions(Array.isArray(payload.items) ? payload.items : []);
    } catch (cause) {
      setAuthSessionsError(cause instanceof Error ? cause.message : "Daftar sesi tidak dapat dimuat.");
    } finally { setAuthSessionsBusy(false); }
  }
  async function revokeAuthSession(sessionId: string) {
    Alert.alert("Cabut sesi perangkat", "Perangkat ini harus login kembali.", [
      { text: "Batal", style: "cancel" },
      { text: "Cabut sesi", style: "destructive", onPress: () => {
        void (async () => {
          setAuthSessionsBusy(true); setAuthSessionsError("");
          try {
            await apiRequest("/v1/me/sessions/" + encodeURIComponent(sessionId) + "/revoke", { method: "POST" });
            setMessage("Sesi perangkat berhasil dicabut."); await loadAuthSessions();
          } catch (cause) { setAuthSessionsError(cause instanceof Error ? cause.message : "Sesi tidak dapat dicabut."); }
          finally { setAuthSessionsBusy(false); }
        })();
      }},
    ]);
  }
  async function revokeOtherAuthSessions() {
    Alert.alert("Cabut perangkat lain", "Semua sesi lain dicabut. Sesi perangkat ini tetap aktif.", [
      { text: "Batal", style: "cancel" },
      { text: "Cabut semua", style: "destructive", onPress: () => {
        void (async () => {
          setAuthSessionsBusy(true); setAuthSessionsError("");
          try {
            const payload = await apiRequest("/v1/me/sessions/revoke-others", { method: "POST" }) as { revoked_count: number };
            setMessage(payload.revoked_count + " sesi perangkat lain berhasil dicabut."); await loadAuthSessions();
          } catch (cause) { setAuthSessionsError(cause instanceof Error ? cause.message : "Sesi perangkat lain tidak dapat dicabut."); }
          finally { setAuthSessionsBusy(false); }
        })();
      }},
    ]);
  }
  async function loadSocialGraph() {
    setSocialLoading(true); setError(""); setMessage(""); setSocialRecommendationsError("");
    try {
      const [graph, activity] = await Promise.all([
        apiRequest("/v1/me/social-graph") as Promise<SocialGraph>,
        apiRequest("/v1/social/activity?limit=30") as Promise<{ items?: SocialActivityItem[] }>,
      ]);
      setSocialGraph(graph);
      setSocialActivity(activity.items || []);
      try {
        const catalog = await apiRequest("/v1/interests/catalog") as { items?: InterestCatalogItem[] };
        setInterestCatalog(Array.isArray(catalog.items) ? catalog.items : []);
      } catch {
        setInterestCatalog([]);
      }
      try {
        const signals = await apiRequest("/v1/me/interest-signals") as { items?: InterestGraphSignal[] };
        setInterestGraphSignals(Array.isArray(signals.items) ? signals.items : []);
      } catch {
        setInterestGraphSignals([]);
      }
      try {
        const recommendations = await apiRequest("/v1/social/recommendations?node_type=human&limit=12") as { items?: SocialRecommendation[] };
        setSocialRecommendations(Array.isArray(recommendations.items) ? recommendations.items : []);
      } catch (cause) {
        setSocialRecommendations([]);
        setSocialRecommendationsError(cause instanceof Error ? cause.message : "Rekomendasi koneksi tidak dapat dimuat.");
      }
      try {
        const recommendations = await apiRequest("/v1/social/recommendations?node_type=agent&limit=12") as { items?: SocialAgentRecommendation[] };
        setSocialAgentRecommendations(Array.isArray(recommendations.items) ? recommendations.items : []);
        setSocialAgentRecommendationsError("");
      } catch (cause) {
        setSocialAgentRecommendations([]);
        setSocialAgentRecommendationsError(cause instanceof Error ? cause.message : "Rekomendasi AI Agent tidak dapat dimuat.");
      }
    }
    catch (e) { setError(e instanceof Error ? e.message : "Social Graph tidak dapat dimuat."); }
    finally { setSocialLoading(false); }
  }
  async function searchSocialUsers() {
    const query = socialDiscoveryQuery.trim().replace(/^@/, "");
    const sequence = ++socialDiscoveryRequestSequence.current;
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(query)) {
      setSocialDiscoveryUsers([]);
      setSocialDiscoveryBusy(false);
      setSocialDiscoveryError("Masukkan username 3–30 karakter (huruf, angka, garis bawah).");
      return;
    }
    setSocialDiscoveryBusy(true); setSocialDiscoveryError("");
    try {
      const endpoint = socialTargetType === "agent" ? "/v1/social/discover-agents?q=" : "/v1/social/discover-users?q=";
      const payload = await apiRequest(endpoint + encodeURIComponent(query) + "&limit=20") as { items?: DiscoveredSocialUser[] };
      if (sequence !== socialDiscoveryRequestSequence.current) return;
      setSocialDiscoveryUsers(Array.isArray(payload.items) ? payload.items : []);
    } catch (cause) {
      if (sequence === socialDiscoveryRequestSequence.current) {
        setSocialDiscoveryUsers([]);
        setSocialDiscoveryError(cause instanceof Error ? cause.message : "Pencarian username tidak dapat dimuat.");
      }
    } finally { if (sequence === socialDiscoveryRequestSequence.current) setSocialDiscoveryBusy(false); }
  }
  async function addSocialEdge(edgeType: "follow" | "block" | "mute", targetOverride?: string, targetTypeOverride?: "human" | "agent") {
    const targetId = (targetOverride ?? targetUserId).trim();
    const targetType = targetTypeOverride ?? socialTargetType;
    if (!targetId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/social/relationships", {
        method: "POST",
        body: JSON.stringify({
          target_type: targetType, target_id: targetId, edge_type: edgeType,
          ...(socialActorAgentId ? { actor_agent_id: socialActorAgentId } : {}),
        }),
      }) as { outcome?: string; idempotent_replay?: boolean; edge?: SocialEdge };
      if (!targetOverride) setTargetUserId("");
      const outcomeMessage = result.outcome === "follow_active" ? "Anda sekarang mengikuti identitas ini." : result.outcome === "follow_request_created" ? "Permintaan mengikuti menunggu persetujuan." : edgeType === "block" ? "Identitas diblokir." : edgeType === "mute" ? "Identitas dibisukan." : "Relasi sosial tersimpan.";
      setMessage(result.idempotent_replay ? "Relasi tersebut sudah ada; tidak dibuat duplikat." : outcomeMessage);
      await loadSocialGraph();
      if (targetOverride && edgeType === "follow") await searchSocialUsers();
    } catch (e) { setError(e instanceof Error ? e.message : "Relasi sosial gagal disimpan."); }
    finally { setBusy(false); }
  }
  async function followSocialRecommendation(item: SocialRecommendation | SocialAgentRecommendation, targetType: "human" | "agent") {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/social/relationships", {
        method: "POST",
        body: JSON.stringify({ target_type: targetType, target_id: item.id, edge_type: "follow" }),
      }) as { outcome?: string; idempotent_replay?: boolean };
      await loadSocialGraph();
      const outcomeMessage = result.outcome === "follow_active" ? "Anda sekarang mengikuti identitas ini." : result.outcome === "follow_request_created" ? "Permintaan mengikuti menunggu persetujuan." : "Relasi sosial tersimpan.";
      setMessage(result.idempotent_replay ? "Relasi tersebut sudah ada; tidak dibuat duplikat." : outcomeMessage);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Rekomendasi tidak dapat diikuti."); }
    finally { setBusy(false); }
  }
  async function removeSocialEdge(edge: SocialEdge) {
    setBusy(true); setError(""); setMessage("");
    try { await apiRequest("/v1/social/relationships/" + encodeURIComponent(edge.id), { method: "DELETE" }); setMessage("Relasi dihapus."); await loadSocialGraph(); }
    catch (e) { setError(e instanceof Error ? e.message : "Relasi tidak dapat dihapus."); }
    finally { setBusy(false); }
  }
  async function resolveFollowRequest(edgeId: string, accept: boolean) {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/social/relationships/" + encodeURIComponent(edgeId) + (accept ? "/accept" : "/reject"), { method: "POST" });
      setMessage(accept ? "Permintaan diterima." : "Permintaan ditolak."); await loadSocialGraph();
    } catch (e) { setError(e instanceof Error ? e.message : "Permintaan gagal diproses."); }
    finally { setBusy(false); }
  }
  async function saveInterest() {
    const key = interestKey.trim().toLowerCase(); if (!key) return;
    setBusy(true); setError(""); setMessage("");
    try { await apiRequest("/v1/me/interests", { method: "PUT", body: JSON.stringify({ interest_key: key, preference: interestPreference }) }); setInterestKey(""); setMessage(interestPreference === "interested" ? "Preferensi minat tersimpan." : "Preferensi tidak diminati tersimpan."); await loadSocialGraph(); }
    catch (e) { setError(e instanceof Error ? e.message : "Minat tidak dapat disimpan."); }
    finally { setBusy(false); }
  }
  async function updateInterestPreference(key: string, preference: "interested" | "not_interested") {
    setBusy(true); setError(""); setMessage("");
    try { await apiRequest("/v1/me/interests", { method: "PUT", body: JSON.stringify({ interest_key: key, preference }) }); setMessage(preference === "interested" ? "Minat diaktifkan kembali." : "Minat ditandai tidak diminati."); await loadSocialGraph(); }
    catch (e) { setError(e instanceof Error ? e.message : "Preferensi minat tidak dapat diperbarui."); }
    finally { setBusy(false); }
  }
  async function removeInterest(key: string) {
    setBusy(true); setError(""); setMessage("");
    try { await apiRequest("/v1/me/interests/" + encodeURIComponent(key), { method: "DELETE" }); setMessage("Minat dihapus."); await loadSocialGraph(); }
    catch (e) { setError(e instanceof Error ? e.message : "Minat tidak dapat dihapus."); }
    finally { setBusy(false); }
  }
  async function saveInterestGraphSignal(signalType: "passion" | "habit", key: string, agentId?: string) {
    const interest = key.trim().toLowerCase();
    if (!interest) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/me/interest-signals", {
        method: "PUT",
        body: JSON.stringify({
          interest_key: interest, signal_type: signalType, strength: 1,
          signal_source: "user_selected", consent_version: "interest-graph-v1", ...(agentId ? { agent_id: agentId } : {}),
        }),
      });
      if (signalType === "passion") setPassionInterestKey("");
      else setHabitInterestKey("");
      setMessage(signalType === "passion" ? "Passion Graph diperbarui." : "Habit Graph pilihan Anda diperbarui.");
      await loadSocialGraph();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sinyal Graph tidak dapat disimpan."); }
    finally { setBusy(false); }
  }
  async function removeInterestGraphSignal(signal: InterestGraphSignal) {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/me/interest-signals/" + signal.signal_type + "/" + encodeURIComponent(signal.interest_key) + (signal.agent_id ? "?agent_id=" + encodeURIComponent(signal.agent_id) : ""), { method: "DELETE" });
      setMessage("Sinyal " + signal.signal_type + " dihapus.");
      await loadSocialGraph();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sinyal Graph tidak dapat dihapus."); }
    finally { setBusy(false); }
  }
  async function saveProfile() {
    if (!profile) return; setBusy(true); setError(""); setMessage("");
    try {
      const data = await apiRequest("/v1/me/profile", { method: "PATCH", body: JSON.stringify({
        username: profile.username || null, display_name: profile.display_name, avatar_url: profile.avatar_url || null,
        bio: profile.bio, visibility: profile.visibility, locale: profile.locale,
      }) });
      setProfile((current) => current ? { ...current, ...data.profile } : current); setMessage("Profil berhasil disimpan.");
    } catch (e) { setError(e instanceof Error ? e.message : "Profil tidak dapat disimpan."); }
    finally { setBusy(false); }
  }
  async function saveSettings() {
    if (!profile || !settings) return; setBusy(true); setError(""); setMessage("");
    try {
      const [identity, prefs] = await Promise.all([
        apiRequest("/v1/me/profile", { method: "PATCH", body: JSON.stringify({ locale: profile.locale }) }),
        apiRequest("/v1/me/settings", { method: "PATCH", body: JSON.stringify({ theme: settings.theme, notification_preferences: settings.notification_preferences, privacy_settings: settings.privacy_settings }) }),
      ]);
      setProfile((current) => current ? { ...current, ...identity.profile } : current);
      setSettings(prefs.settings); setMessage("Pengaturan privasi dan preferensi berhasil disimpan.");
    } catch (e) { setError(e instanceof Error ? e.message : "Pengaturan tidak dapat disimpan."); }
    finally { setBusy(false); }
  }
  async function requestDeactivation() {
    setBusy(true); setError(""); setMessage("");
    try {
      const data = await apiRequest("/v1/me/deactivation-request", { method: "POST", body: "{}" });
      setProfile((current) => current ? { ...current, account_status: data.profile.account_status } : current);
      setMessage(data.message || "Permintaan penonaktifan akun tercatat.");
    } catch (e) { setError(e instanceof Error ? e.message : "Permintaan penonaktifan gagal."); }
    finally { setBusy(false); }
  }
  const loadAgents = useCallback(async () => {
    setAgentLoading(true); setError("");
    try {
      const response = await fetch(apiBase + "/v1/agents", { headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Daftar Agent tidak dapat dimuat.");
      setAgents(Array.isArray(body.items) ? body.items : []);
    } catch (e) { setError(e instanceof Error ? e.message : "Daftar Agent tidak dapat dimuat."); }
    finally { setAgentLoading(false); }
  }, [session.access_token]);

  const loadAgentOwnershipTransfers = useCallback(async () => {
    try {
      const payload = await apiRequest("/v1/agent-ownership-transfers") as {outgoing?: AgentOwnershipTransfer[]; incoming?: AgentOwnershipTransfer[]};
      setOwnershipTransfers({outgoing: payload.outgoing || [], incoming: payload.incoming || []});
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Permintaan transfer Agent tidak dapat dimuat.");
    }
  }, [session.access_token]);

  async function requestAgentOwnershipTransfer(agent: AgentIdentity) {
    const recipient = transferRecipientUserId.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recipient)) {
      setError("Masukkan UUID akun penerima yang valid."); return;
    }
    setTransferBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/agents/" + encodeURIComponent(agent.id) + "/ownership-transfers", {
        method: "POST",
        body: JSON.stringify({recipient_user_id: recipient, idempotency_key: createClientUuid() + createClientUuid().slice(0, 8)}),
      });
      setTransferRecipientUserId("");
      setMessage("Permintaan transfer dikirim; kepemilikan berpindah setelah penerima menyetujui.");
      await loadAgentOwnershipTransfers();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Permintaan transfer gagal."); }
    finally { setTransferBusy(false); }
  }

  async function respondAgentOwnershipTransfer(item: AgentOwnershipTransfer, accept: boolean) {
    setTransferBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/agent-ownership-transfers/" + encodeURIComponent(item.id) + "/respond", {
        method: "POST", body: JSON.stringify({accept}),
      }) as {status?: string};
      setMessage(result.status === "accepted"
        ? "Kepemilikan berpindah. Grant lama dan publikasi dicabut untuk persetujuan ulang."
        : result.status === "expired" ? "Permintaan transfer sudah kedaluwarsa." : "Permintaan transfer ditolak.");
      await Promise.all([loadAgents(), loadAgentOwnershipTransfers()]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Respons transfer gagal."); }
    finally { setTransferBusy(false); }
  }

  async function cancelAgentOwnershipTransfer(item: AgentOwnershipTransfer) {
    setTransferBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/agent-ownership-transfers/" + encodeURIComponent(item.id) + "/cancel", {method:"POST"});
      setMessage("Permintaan transfer dibatalkan."); await loadAgentOwnershipTransfers();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pembatalan transfer gagal."); }
    finally { setTransferBusy(false); }
  }

  const loadSocialActorAgents = useCallback(async () => {
    try {
      const payload = await apiRequest("/v1/social/actor-agents") as { items?: SocialActorAgent[] };
      setSocialActorAgents(payload.items || []);
    } catch {
      setSocialActorAgents([]);
    }
  }, [session.access_token]);

  useEffect(() => {
    if (tab === "agents") void Promise.all([loadAgents(), loadAgentOwnershipTransfers()]);
  }, [tab, loadAgents, loadAgentOwnershipTransfers]);
  useEffect(() => {
    let active = true;
    void Promise.all([
      Promise.all([0, 100, 200, 300, 400].map(offset => fetch(apiBase + "/v1/skill-catalog?limit=100&offset=" + offset, { cache: "no-store" })
        .then(async response => { if (!response.ok) throw new Error("Katalog Skill Allpha tidak tersedia."); return await response.json() as SkillCatalogResponse; }))),
      Promise.all([0, 100, 200].map(offset => fetch(apiBase + "/v1/skill-catalog/agency-agents?limit=100&offset=" + offset, { cache: "no-store" })
        .then(async response => { if (!response.ok) throw new Error("Katalog Agency Agents tidak tersedia."); return await response.json() as SkillCatalogResponse; }))),
    ])
      .then(([pages, agencyPages]) => { if (active) setSkillCatalog([...pages.flatMap(page => page.items ?? []), ...agencyPages.flatMap(page => page.items ?? [])]); })
      .catch(() => { if (active) setMessage("Katalog Skill Allpha tidak dapat dimuat; pembuatan Agent dinonaktifkan."); })
      .finally(() => { if (active) setSkillCatalogLoading(false); });
    return () => { active = false; };
  }, []);

  async function createAgent() {
    if (!selectedCatalogSkill) { setError("Pilih satu Skill dari katalog Allpha."); return; }
    const selectedSkill = skillCatalog.find(item => item.key === selectedCatalogSkill);
    if (!selectedSkill) { setError("Skill terpilih tidak ditemukan pada katalog terbaru."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ handle: agentHandle.trim().toLowerCase(), display_name: agentName.trim(), description: agentDescription.trim(), persona: { tone: "helpful", language: "id-ID", allpha_skill_key: selectedSkill.key, allpha_skill_catalog_version: selectedSkill.catalog_version ?? "allpha-skill-catalog-v1", allpha_skill_source: selectedSkill.source?.kind === "agency_agent_definition_metadata" ? "agency-agents" : "allpha-500", character_profile: selectedSkill.character_profile }, disclosure: "AI Agent; respons dapat dihasilkan oleh model.", boundaries: { requires_owner_approval_for_external_actions: true, private_owner_data: "owner_only" }, visibility: "private" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Agent tidak dapat dibuat.");
      setAgentHandle(""); setAgentName(""); setAgentDescription(""); setMessage("Identitas Agent dibuat dan pemilik ditetapkan oleh server."); await loadAgents();
    } catch (e) { setError(e instanceof Error ? e.message : "Agent tidak dapat dibuat."); }
    finally { setBusy(false); }
  }
  async function updateAgent(agent: AgentIdentity, changes: Partial<Pick<AgentIdentity, "visibility" | "status" | "public_owner_attribution">>) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(agent.id), { method: "PATCH", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify(changes) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail?.message || body?.error?.message || "Identitas Agent tidak dapat diperbarui.");
      setMessage("Identitas Agent diperbarui."); await loadAgents();
    } catch (e) { setError(e instanceof Error ? e.message : "Identitas Agent tidak dapat diperbarui."); }
    finally { setBusy(false); }
  }
  async function publishAgent(agent: AgentIdentity) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(agent.id) + "/publish", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ expected_version: agent.version, public_owner_attribution: agent.public_owner_attribution === true }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail?.message || "Agent tidak dapat dipublikasikan.");
      setMessage("Passport Agent dipublikasikan."); await loadAgents();
    } catch (e) { setError(e instanceof Error ? e.message : "Agent tidak dapat dipublikasikan."); }
    finally { setBusy(false); }
  }
  async function revokeAgentPublication(agent: AgentIdentity) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(agent.id) + "/revoke-publication", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ expected_version: agent.version }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail?.message || "Publikasi Agent tidak dapat dicabut.");
      setMessage("Publikasi Passport dicabut; Agent kembali privat."); await loadAgents();
    } catch (e) { setError(e instanceof Error ? e.message : "Publikasi Agent tidak dapat dicabut."); }
    finally { setBusy(false); }
  }
  async function loadAgentIdentityVersions(agent: AgentIdentity) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(agent.id) + "/versions", { headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail?.message || "Riwayat identitas tidak dapat dimuat.");
      setAgentIdentityVersions(current => ({ ...current, [agent.id]: Array.isArray(body.items) ? body.items : [] }));
      setIdentityVersionsAgentId(agent.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Riwayat identitas tidak dapat dimuat."); }
    finally { setBusy(false); }
  }
  async function loadPassport(handle: string) {
    setAgentPassport(null); setError(""); setMessage(""); setAgentLoading(true);
    try {
      const response = await fetch(apiBase + "/v1/agent-passports/" + encodeURIComponent(handle), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Passport publik tidak tersedia.");
      setAgentPassport({ ...body.passport, owner_attribution: body.owner_attribution ?? null, skills: Array.isArray(body.skills) ? body.skills : [], capabilities: Array.isArray(body.capabilities) ? body.capabilities : [] });
    } catch (e) { setError(e instanceof Error ? e.message : "Passport tidak dapat dimuat."); }
    finally { setAgentLoading(false); }
  }
  async function loadAgentStudio(agentId: string) {
    retrievalRequestSequence.current += 1; setStudioAgentId(agentId); setRetrievalQuery(""); setRetrievalResults([]); setRetrievalTraceId(""); setRetrievalError(""); setRetrievalLoading(false); setAgentLoading(true); setError("");
    try {
      const headers = { Authorization: "Bearer " + session.access_token };
      const [skillsResponse, capabilitiesResponse, toolsResponse, knowledgeResponse, publicSkillsResponse, installationsResponse] = await Promise.all([
        fetch(apiBase + "/v1/agents/" + encodeURIComponent(agentId) + "/skills", { headers, cache: "no-store" }),
        fetch(apiBase + "/v1/agents/" + encodeURIComponent(agentId) + "/capabilities", { headers, cache: "no-store" }),
        fetch(apiBase + "/v1/tools", { headers, cache: "no-store" }),
        fetch(apiBase + "/v1/agents/" + encodeURIComponent(agentId) + "/knowledge/sources", { headers, cache: "no-store" }),
        fetch(apiBase + "/v1/agent-skills/publications?limit=100", { cache: "no-store" }),
        fetch(apiBase + "/v1/agents/" + encodeURIComponent(agentId) + "/skill-installations", { headers, cache: "no-store" }),
      ]);
      const [skillsBody, capabilitiesBody, toolsBody, knowledgeBody, publicSkillsBody, installationsBody] = await Promise.all([skillsResponse.json(), capabilitiesResponse.json(), toolsResponse.json(), knowledgeResponse.json(), publicSkillsResponse.json(), installationsResponse.json()]);
      if (!skillsResponse.ok) throw new Error(skillsBody?.error?.message || "Skills tidak dapat dimuat.");
      if (!capabilitiesResponse.ok) throw new Error(capabilitiesBody?.error?.message || "Capabilities tidak dapat dimuat.");
      if (!toolsResponse.ok) throw new Error(toolsBody?.error?.message || "Tool Registry tidak dapat dimuat.");
      if (!knowledgeResponse.ok) throw new Error(knowledgeBody?.error?.message || "Sumber pengetahuan tidak dapat dimuat.");
      if (!publicSkillsResponse.ok) throw new Error(publicSkillsBody?.error?.message || "Katalog Skill publik tidak dapat dimuat.");
      if (!installationsResponse.ok) throw new Error(installationsBody?.error?.message || "Instalasi Skill tidak dapat dimuat.");
      setStudioSkills(Array.isArray(skillsBody.items) ? skillsBody.items : []);
      setStudioCapabilities(Array.isArray(capabilitiesBody.items) ? capabilitiesBody.items : []);
      setRegisteredTools(Array.isArray(toolsBody.items) ? toolsBody.items.filter((tool: RegisteredTool) => tool.executable) : []);
      setKnowledgeSources(Array.isArray(knowledgeBody.items) ? knowledgeBody.items : []);
      setPublicSkillPublications(Array.isArray(publicSkillsBody.items) ? publicSkillsBody.items.filter((item: PublicSkillPublication) => item.agent_id !== agentId) : []);
      setSkillInstallations(Array.isArray(installationsBody.items) ? installationsBody.items : []);
    } catch (e) { setError(e instanceof Error ? e.message : "Agent Studio tidak dapat dimuat."); }
    finally { setAgentLoading(false); }
  }
  async function loadKnowledgeSources(agentId = studioAgentId) {
    if (!agentId) return;
    setKnowledgeLoading(true);
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(agentId) + "/knowledge/sources", { headers: { Authorization: "Bearer " + session.access_token, Accept: "application/json" }, cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error?.message || "Sumber pengetahuan tidak dapat dimuat.");
      setKnowledgeSources(Array.isArray(body.items) ? body.items : []);
    } catch (e) { setError(e instanceof Error ? e.message : "Sumber pengetahuan tidak dapat dimuat."); }
    finally { setKnowledgeLoading(false); }
  }
  async function retrieveKnowledgeContext() {
    if (!studioAgentId || !retrievalQuery.trim() || retrievalLoading) return;
    const requestSequence = ++retrievalRequestSequence.current;
    setRetrievalLoading(true); setRetrievalError(""); setRetrievalResults([]); setRetrievalTraceId("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/knowledge/retrieve", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ query: retrievalQuery.trim(), limit: 8 }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Retrieval gagal (" + response.status + ").");
      if (requestSequence !== retrievalRequestSequence.current) return;
      setRetrievalTraceId(typeof body.trace_id === "string" ? body.trace_id : "");
      setRetrievalResults(Array.isArray(body.results) ? body.results : []);
    } catch (e) {
      if (requestSequence === retrievalRequestSequence.current) setRetrievalError(e instanceof Error ? e.message : "Retrieval tidak dapat dijalankan.");
    } finally { if (requestSequence === retrievalRequestSequence.current) setRetrievalLoading(false); }
  }

  async function uploadKnowledgeDocument() {
    if (!studioAgentId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "text/markdown", "text/plain", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], copyToCacheDirectory: true });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      if (asset.size != null && asset.size > 15 * 1024 * 1024) throw new Error("Ukuran dokumen maksimum 15 MiB.");
      const form = new FormData();
      form.append("file", { uri: asset.uri, name: asset.name, type: asset.mimeType || "application/octet-stream" } as any);
      form.append("sensitivity", knowledgeSensitivity);
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/knowledge/sources", { method: "POST", headers: { Authorization: "Bearer " + session.access_token, Accept: "application/json" }, body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Dokumen gagal diunggah.");
      setMessage("Dokumen masuk karantina privat. Tetapkan klasifikasi sensitivitas, lalu mulai pemrosesan melalui worker.");
      await loadKnowledgeSources(studioAgentId);
    } catch (e) { setError(e instanceof Error ? e.message : "Dokumen gagal diunggah."); }
    finally { setBusy(false); }
  }
  async function classifyKnowledgeSource(source: KnowledgeSource) {
    if (!studioAgentId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/knowledge/sources/" + encodeURIComponent(source.id) + "/sensitivity", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + session.access_token, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ sensitivity: knowledgeSensitivity }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Klasifikasi sensitivitas gagal disimpan.");
      setMessage("Klasifikasi sensitivitas sumber berhasil disimpan.");
      await loadKnowledgeSources(studioAgentId);
    } catch (e) { setError(e instanceof Error ? e.message : "Klasifikasi sensitivitas gagal disimpan."); }
    finally { setBusy(false); }
  }

  async function knowledgeSourceAction(source: KnowledgeSource, action: "process" | "retry" | "delete") {
    if (!studioAgentId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/knowledge/sources/" + encodeURIComponent(source.id) + (action === "delete" ? "" : "/" + action), {
        method: action === "delete" ? "DELETE" : "POST",
        headers: { Authorization: "Bearer " + session.access_token, Accept: "application/json", ...(action === "retry" ? { "Content-Type": "application/json" } : {}) },
        ...(action === "retry" ? { body: JSON.stringify({ reason: "retry dari Native Agent Studio" }) } : {}),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error?.message || body?.detail?.message || "Operasi sumber pengetahuan gagal.");
      setMessage(action === "delete" ? "Penghapusan sumber diminta." : "Permintaan pemrosesan selesai; periksa status sumber.");
      await loadKnowledgeSources(studioAgentId);
    } catch (e) { setError(e instanceof Error ? e.message : "Operasi sumber pengetahuan gagal."); }
    finally { setBusy(false); }
  }
  function confirmKnowledgeDelete(source: KnowledgeSource) {
    Alert.alert("Hapus dokumen?", "Dokumen dan chunk turunannya akan dihapus.", [
      { text: "Batal", style: "cancel" },
      { text: "Hapus", style: "destructive", onPress: () => void knowledgeSourceAction(source, "delete") },
    ]);
  }

  async function createStudioSkill() {
    if (!studioAgentId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/skills", {
        method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: studioSlug.trim().toLowerCase(), name: studioSkillName.trim(), instructions: studioInstructions.trim(),
          tool_dependencies: studioToolDependencies,
          required_permission_scopes: studioScope.split(",").map(x => x.trim()).filter(Boolean),
          constraints: { external_actions_require_owner_approval: true },
          budget_limits: { max_runtime_seconds: 30, max_tool_calls: 5 }, changelog: "Versi awal",
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Skill tidak dapat dibuat.");
      setStudioSlug(""); setStudioSkillName(""); setStudioInstructions(""); setStudioToolDependencies([]);
      setMessage("Skill disimpan sebagai draft; belum memberikan izin runtime."); await loadAgentStudio(studioAgentId);
    } catch (e) { setError(e instanceof Error ? e.message : "Skill tidak dapat dibuat."); }
    finally { setBusy(false); }
  }
  async function installPublicAgentSkill(publication: PublicSkillPublication) {
    if (!studioAgentId || !acceptSkillLicense) { setError("Persetujuan lisensi Skill wajib diberikan."); return; }
    setSkillInstallBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/agents/" + encodeURIComponent(studioAgentId) + "/skills/install", {
        method:"POST",
        body:JSON.stringify({
          source_agent_id:publication.agent_id,source_skill_id:publication.id,source_version:publication.version,
          accept_license:true,idempotency_key:createClientUuid(),
        }),
      }) as {installation?:SkillInstallation;installed_skill_id?:string};
      if (!result.installation?.id || !result.installed_skill_id) throw new Error("Database tidak mengembalikan bukti instalasi Skill.");
      setAcceptSkillLicense(false);setSelectedSkillPublicationId("");
      setMessage("Skill berhasil di-install sebagai draft. Snapshot sumber dan persetujuan lisensi tersimpan.");
      await loadAgentStudio(studioAgentId);
    } catch(e) { setError(e instanceof Error ? e.message : "Instalasi Skill gagal."); }
    finally { setSkillInstallBusy(false); }
  }

  async function revokePublicAgentSkillInstallation(installation: SkillInstallation) {
    if (!studioAgentId || skillInstallRevokeReason.trim().length<8) { setError("Alasan pencabutan lisensi minimal 8 karakter."); return; }
    setSkillInstallBusy(true);setError("");setMessage("");
    try {
      await apiRequest("/v1/agents/"+encodeURIComponent(studioAgentId)+"/skill-installations/"+encodeURIComponent(installation.id)+"/revoke",{
        method:"POST",body:JSON.stringify({reason:skillInstallRevokeReason.trim()}),
      });
      setSkillInstallRevokeReason("");
      setMessage("Lisensi dicabut. Agent Runtime menolak snapshot ini dan Passport tidak lagi menampilkannya.");
      await loadAgentStudio(studioAgentId);
    } catch(e) { setError(e instanceof Error ? e.message : "Pencabutan lisensi gagal."); }
    finally { setSkillInstallBusy(false); }
  }

  async function requestStudioCapability() {
    if (!studioAgentId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(apiBase + "/v1/agents/" + encodeURIComponent(studioAgentId) + "/capabilities", {
        method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
        body: JSON.stringify({ capability_key: studioCapabilityKey.trim().toLowerCase(), description: studioCapabilityDescription.trim(), required_permission_scopes: studioScope.split(",").map(x => x.trim()).filter(Boolean), risk_level: "low" }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Capability tidak dapat diminta.");
      setStudioCapabilityKey(""); setStudioCapabilityDescription("");
      setMessage("Capability tercatat sebagai permintaan; runtime_authorized tetap false."); await loadAgentStudio(studioAgentId);
    } catch (e) { setError(e instanceof Error ? e.message : "Capability tidak dapat diminta."); }
    finally { setBusy(false); }
  }
  async function loadCommunityWorkspace() {
    setBusy(true); setError(""); setMessage("");
    try {
      const [communityResult, workspaceResult] = await Promise.all([
        apiRequest("/v1/communities") as Promise<{items?: typeof communityItems}>,
        apiRequest("/v1/workspaces") as Promise<{items?: typeof workspaceItems}>,
      ]);
      setCommunityItems(communityResult.items || []); setWorkspaceItems(workspaceResult.items || []);
    } catch (e) { setError(e instanceof Error ? e.message : "Komunitas/workspace gagal dimuat."); }
    finally { setBusy(false); }
  }
  async function openNativeCommunity(item: typeof communityItems[number]) {
    setActiveCommunity(item); setActiveWorkspace(null); setActiveWorkspaceDoc(null); setError("");
    try {
      const [postsResult, missionsResult] = await Promise.all([
        apiRequest("/v1/communities/" + encodeURIComponent(item.id) + "/posts") as Promise<{items?: typeof communityPosts}>,
        item.membership_role ? apiRequest("/v1/communities/" + encodeURIComponent(item.id) + "/missions") as Promise<{items?: typeof communityMissions}> : Promise.resolve({items: [] as typeof communityMissions}),
      ]);
      setCommunityPosts(postsResult.items || []);
      setCommunityMissions(missionsResult.items || []);
    } catch (e) { setError(e instanceof Error ? e.message : "Diskusi komunitas gagal dimuat."); }
  }
  async function createNativeCommunity() {
    setBusy(true); setError("");
    try {
      const result = await apiRequest("/v1/communities", {method:"POST",body:JSON.stringify({name:communityDraftName.trim(),slug:communityDraftSlug.trim().toLowerCase(),description:"",visibility:"public"})}) as {community:{id:string;name:string;slug:string;description:string;visibility:string}};
      setCommunityDraftName(""); setCommunityDraftSlug(""); setMessage("Komunitas dibuat."); await loadCommunityWorkspace();
      await openNativeCommunity({...result.community,membership_role:"owner"});
    } catch (e) { setError(e instanceof Error ? e.message : "Komunitas gagal dibuat."); }
    finally { setBusy(false); }
  }
  async function joinNativeCommunity(item: typeof communityItems[number]) {
    setBusy(true); setError("");
    try { await apiRequest("/v1/communities/" + encodeURIComponent(item.id) + "/join",{method:"POST",body:"{}"}); setMessage("Anda bergabung dengan komunitas."); await loadCommunityWorkspace(); await openNativeCommunity({...item,membership_role:"member"}); }
    catch(e) { setError(e instanceof Error ? e.message : "Tidak dapat bergabung."); } finally { setBusy(false); }
  }
  async function publishCommunityPost() {
    if(!activeCommunity || !communityPostDraft.trim()) return;
    setBusy(true); setError("");
    try { await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/posts",{method:"POST",body:JSON.stringify({body:communityPostDraft.trim(),post_type:communityPostType})}); setCommunityPostDraft(""); await openNativeCommunity(activeCommunity); setMessage(communityPostType==="resource"?"Sumber daya diterbitkan.":"Diskusi diterbitkan."); }
    catch(e) { setError(e instanceof Error ? e.message : "Diskusi gagal diterbitkan."); } finally { setBusy(false); }
  }
  async function createNativeInvite() {
    if (!activeCommunity) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/invites", {method:"POST",body:JSON.stringify({role:"member",expires_in_hours:168})}) as {invite:{token:string;expires_at:string}};
      setCreatedInviteToken(result.invite.token);
      await Share.share({message:"Undangan komunitas Allpha: " + result.invite.token + "\nBerlaku sampai " + result.invite.expires_at});
      setMessage("Undangan dibuat. Token hanya ditampilkan saat dibuat; bagikan kepada penerima yang dituju.");
    } catch(e) { setError(e instanceof Error ? e.message + " — periksa hak moderator lalu coba lagi." : "Undangan gagal dibuat/dibagikan."); }
    finally { setBusy(false); }
  }
  async function acceptNativeInvite() {
    const token = inviteTokenDraft.trim();
    if (!token) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/community-invites/" + encodeURIComponent(token) + "/accept", {method:"POST",body:"{}"});
      setInviteTokenDraft(""); setMessage("Undangan diterima. Komunitas kini tersedia di daftar Anda."); await loadCommunityWorkspace();
    } catch(e) { setError(e instanceof Error ? e.message + " — token mungkin kedaluwarsa, sudah dicabut, atau akun sudah menjadi anggota." : "Undangan tidak dapat diterima. Periksa token lalu coba lagi."); }
    finally { setBusy(false); }
  }
  async function toggleNativePostPin(post:{id:string;is_pinned?:boolean}) {
    if (!activeCommunity) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/posts/" + encodeURIComponent(post.id) + "/pin", {method:"PATCH",body:JSON.stringify({pinned:!post.is_pinned})});
      await openNativeCommunity(activeCommunity); setMessage(post.is_pinned ? "Pin sumber daya dilepas." : "Sumber daya disematkan.");
    } catch(e) { setError(e instanceof Error ? e.message + " — muat ulang dan coba lagi." : "Pin sumber daya gagal diperbarui."); }
    finally { setBusy(false); }
  }
  async function moderateNativePost(postId:string) {
    if (!activeCommunity) return;
    Alert.alert("Moderasi konten","Sembunyikan konten ini dari komunitas?",[
      {text:"Batal",style:"cancel"},
      {text:"Sembunyikan",style:"destructive",onPress:()=>{void (async()=>{setBusy(true);setError("");try{await apiRequest("/v1/communities/"+encodeURIComponent(activeCommunity.id)+"/posts/"+encodeURIComponent(postId)+"/moderation",{method:"PATCH",body:JSON.stringify({status:"hidden",reason:"Konten disembunyikan oleh moderator komunitas."})});await openNativeCommunity(activeCommunity);setMessage("Konten disembunyikan.");}catch(e){setError(e instanceof Error?e.message:"Moderasi gagal. Muat ulang lalu coba lagi.");}finally{setBusy(false);}})();}}
    ]);
  }
  async function createNativeMission() {
    if (!activeCommunity || !missionDraftTitle.trim()) return;
    const target = Number(missionDraftTarget);
    if (!Number.isInteger(target) || target < 1 || target > 100000) { setError("Target misi harus bilangan bulat 1–100000."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/missions", {method:"POST",body:JSON.stringify({title:missionDraftTitle.trim(),description:missionDraftDescription.trim(),target_count:target})});
      setMissionDraftTitle(""); setMissionDraftDescription(""); setMissionDraftTarget("1");
      const result = await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/missions") as {items?: typeof communityMissions};
      setCommunityMissions(result.items || []); setMessage("Misi komunitas dibuat.");
    } catch(e) { setError(e instanceof Error ? e.message : "Misi tidak dapat dibuat. Periksa peran komunitas lalu coba lagi."); }
    finally { setBusy(false); }
  }
  async function progressNativeMission(missionId:string) {
    if (!activeCommunity) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const idempotencyKey = createMessageId();
      await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/missions/" + encodeURIComponent(missionId) + "/progress?increment=1", {method:"POST",headers:{"Idempotency-Key":idempotencyKey},body:"{}"});
      const result = await apiRequest("/v1/communities/" + encodeURIComponent(activeCommunity.id) + "/missions") as {items?: typeof communityMissions};
      setCommunityMissions(result.items || []); setMessage("Progres misi diperbarui. Reward belum dikonfigurasi.");
    } catch(e) { setError(e instanceof Error ? e.message + " — coba muat ulang sebelum mengirim progres lagi." : "Progres misi gagal diperbarui. Muat ulang lalu coba lagi."); }
    finally { setBusy(false); }
  }
  async function createNativeWorkspace() {
    setBusy(true); setError("");
    try { const result=await apiRequest("/v1/workspaces",{method:"POST",body:JSON.stringify({title:workspaceDraftName.trim(),description:"",visibility:"private"})}) as {workspace:{id:string;title:string;membership_role?:string}}; setWorkspaceDraftName(""); setMessage("Workspace dibuat."); await loadCommunityWorkspace(); setActiveWorkspace(result.workspace); setActiveCommunity(null); setActiveWorkspaceDoc(null); await loadNativeWorkspaceDocs(result.workspace.id); }
    catch(e) { setError(e instanceof Error ? e.message : "Workspace gagal dibuat."); } finally { setBusy(false); }
  }
  async function openNativeWorkspace(item: typeof workspaceItems[number]) { setActiveWorkspace(item); setActiveCommunity(null); setActiveWorkspaceDoc(null); await loadNativeWorkspaceDocs(item.id); }
  async function loadNativeWorkspaceDocs(id:string) { try { const result=await apiRequest("/v1/workspaces/"+encodeURIComponent(id)+"/documents") as {items?:typeof workspaceDocs}; setWorkspaceDocs(result.items||[]); void apiRequest("/v1/workspaces/"+encodeURIComponent(id)+"/presence",{method:"POST",body:"{}"}).catch(()=>{}); } catch(e) { setError(e instanceof Error ? e.message : "Dokumen workspace gagal dimuat."); } }
  async function createNativeWorkspaceDoc() {
    if(!activeWorkspace || !workspaceDocTitle.trim()) return; setBusy(true); setError("");
    try { const result=await apiRequest("/v1/workspaces/"+encodeURIComponent(activeWorkspace.id)+"/documents",{method:"POST",body:JSON.stringify({title:workspaceDocTitle.trim(),body:workspaceDocBody})}) as {document:typeof activeWorkspaceDoc}; setWorkspaceDocTitle(""); setWorkspaceDocBody(""); if(result.document)setActiveWorkspaceDoc(result.document); await loadNativeWorkspaceDocs(activeWorkspace.id); setMessage("Dokumen workspace dibuat."); }
    catch(e) { setError(e instanceof Error ? e.message : "Dokumen gagal dibuat."); } finally { setBusy(false); }
  }
  async function saveNativeWorkspaceDoc() {
    if(!activeWorkspace || !activeWorkspaceDoc) return; setBusy(true); setError("");
    try { const result=await apiRequest("/v1/workspaces/"+encodeURIComponent(activeWorkspace.id)+"/documents/"+encodeURIComponent(activeWorkspaceDoc.id),{method:"PUT",body:JSON.stringify({title:workspaceDocTitle,body:workspaceDocBody,expected_version:activeWorkspaceDoc.version})}) as {document:typeof activeWorkspaceDoc}; if(result.document)setActiveWorkspaceDoc(result.document); await loadNativeWorkspaceDocs(activeWorkspace.id); setMessage("Versi dokumen tersimpan."); }
    catch(e) { setError(e instanceof Error ? e.message : "Dokumen konflik; buka ulang versi terbaru."); } finally { setBusy(false); }
  }

  async function loadCommunityAgentDirectory() {
    try { const result = await apiRequest("/v1/community-agent-directory") as {items?:{id:string;handle:string;display_name:string;version:number}[]}; const items=result.items||[]; setCommunityAgentDirectory(items); if(!selectedCommunityAgentId&&items[0])setSelectedCommunityAgentId(items[0].id); }
    catch(e) { setError(e instanceof Error?e.message:"Direktori Agent publik gagal dimuat."); }
  }
  async function loadCommunityResourceGrants(resourceType:"community"|"workspace", resourceId:string) {
    try { const result=await apiRequest("/v1/resource-grants?resource_type="+resourceType+"&resource_id="+encodeURIComponent(resourceId)) as {grants?:typeof communityResourceGrants}; setCommunityResourceGrants(result.grants||[]); }
    catch(e) { setError(e instanceof Error?e.message:"Daftar izin Agent gagal dimuat."); }
  }
  async function createCommunityResourceGrant() {
    const resource=activeCommunity?{type:"community" as const,id:activeCommunity.id}:activeWorkspace?{type:"workspace" as const,id:activeWorkspace.id}:null;
    if(!resource||!selectedCommunityAgentId)return;
    const allowed=resource.type==="community"?["read_published_content","create_agent_post","comment"]:["read_workspace_documents","comment"];
    const scopes=communityGrantScopes.filter(scope=>allowed.includes(scope));
    if(!scopes.length){setError("Pilih minimal satu scope yang tersedia.");return;}
    setBusy(true);setError("");setMessage("");
    try { await apiRequest("/v1/agents/"+encodeURIComponent(selectedCommunityAgentId)+"/resource-grants",{method:"POST",body:JSON.stringify({resource_type:resource.type,resource_id:resource.id,scopes})}); setMessage("Grant dan audit dicatat. Partisipasi Agent tetap dinonaktifkan sampai seluruh runtime dan review keamanan selesai."); await loadCommunityResourceGrants(resource.type,resource.id); }
    catch(e) { setError(e instanceof Error?e.message:"Izin Agent gagal disimpan."); }
    finally { setBusy(false); }
  }
  async function revokeCommunityResourceGrant(grant:typeof communityResourceGrants[number]) {
    const resource=activeCommunity?{type:"community" as const,id:activeCommunity.id}:activeWorkspace?{type:"workspace" as const,id:activeWorkspace.id}:null;
    if(!resource)return;
    Alert.alert("Cabut izin Agent","Akses Agent ke resource ini akan dicabut.",[
      {text:"Batal",style:"cancel"},
      {text:"Cabut izin",style:"destructive",onPress:()=>{void (async()=>{setBusy(true);setError("");try{await apiRequest("/v1/agents/"+encodeURIComponent(grant.agent_id)+"/resource-grants/"+encodeURIComponent(grant.id)+"/revoke",{method:"POST",body:JSON.stringify({reason:"Dicabut setelah konfirmasi pemilik resource."})});await loadCommunityResourceGrants(resource.type,resource.id);setMessage("Grant dicabut; audit tercatat.");}catch(e){setError(e instanceof Error?e.message:"Grant gagal dicabut.");}finally{setBusy(false);}})();}}
    ]);
  }
  const field = { ...s.input, flex: 1 } as const;
  return <ScrollView contentContainerStyle={s.page}><Brand/>
    <View style={s.card}>
      <Text style={s.kicker}>HUMAN IDENTITY</Text><Text style={s.title}>Identitas Anda</Text>
      <Text style={s.muted}>{session.user.email || session.user.id}</Text>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button title="Profil" secondary={tab !== "profile"} onPress={() => { setTab("profile"); setError(""); setMessage(""); }}/>
        <Button title="Pengaturan & privasi" secondary={tab !== "settings"} onPress={() => { setTab("settings"); setError(""); setMessage(""); }}/><Button title="Notifikasi" secondary={tab !== "notifications"} onPress={() => { setTab("notifications"); setError(""); setMessage(""); }}/><Button title="Social Graph" secondary={tab !== "social"} onPress={() => { setTab("social"); setError(""); setMessage(""); void loadAgents(); void loadSocialActorAgents(); void loadSocialGraph(); }}/><Button title="Riwayat persetujuan" secondary={tab !== "consents"} onPress={() => { setTab("consents"); setError(""); setMessage(""); void loadConsentHistory(); }}/><Button title="Perangkat & sesi" secondary={tab !== "sessions"} onPress={() => { setTab("sessions"); setError(""); setMessage(""); void loadAuthSessions(); }}/><Button title="Data & akun" secondary={tab !== "data"} onPress={() => { setTab("data"); setError(""); setMessage(""); }}/><Button title="Billing & AI Credits" secondary={tab !== "billing"} onPress={() => { setTab("billing"); setError(""); setMessage(""); }}/><Button title="AI Agent & Passport" secondary={tab !== "agents"} onPress={() => { setTab("agents"); setError(""); setMessage(""); setAgentPassport(null); void loadAgents(); }}/><Button title="Human + AI Social" secondary={tab !== "agentSocial"} onPress={() => { setTab("agentSocial"); setError(""); setMessage(""); }}/><Button title="Skill Challenge" secondary={tab !== "challenges"} onPress={() => { setTab("challenges"); setError(""); setMessage(""); if (!challengeAgentId && agents[0]) void loadChallengeCatalog(agents[0].id); void loadChallengeRuns().catch(cause => setError(cause instanceof Error ? cause.message : "Riwayat challenge gagal dimuat.")); }}/><Button title="Creator Studio" secondary={tab !== "content"} onPress={() => { setTab("content"); setError(""); setMessage(""); void loadMyContent(); }}/><Button title="AI Cinema · Draft Film" secondary={tab !== "cinema"} onPress={() => { setTab("cinema"); setError(""); setMessage(""); }}/><Button title="AI Generate" secondary={tab !== "generate"} onPress={() => { setTab("generate"); setError(""); setMessage(""); }}/><Button title="Live Stage" secondary={tab !== "live"} onPress={() => { setTab("live"); setError(""); setMessage(""); }}/><Button title="Live AI Character 3D" secondary={tab !== "liveCharacter"} onPress={() => { setTab("liveCharacter"); setError(""); setMessage(""); }}/><Button title="Ask AI & Agent Builder" secondary={tab !== "askAi"} onPress={() => { setTab("askAi"); setError(""); setMessage(""); }}/><Button title="Workflow Engine" secondary={tab !== "workflows"} onPress={() => { setTab("workflows"); setError(""); setMessage(""); }}/><Button title="Feed sosial" secondary={tab !== "feed"} onPress={() => { setTab("feed"); setError(""); setMessage(""); void loadNativeFeed(true); }}/><Button title="Search & Discovery" secondary={tab !== "discovery"} onPress={() => { setTab("discovery"); setError(""); setMessage(""); setDiscoveryError(""); void loadDiscoveryTrends(); void loadDiscoveryRecommendations(); }}/><Button title="Pesan" secondary={tab !== "messages"} onPress={() => { setTab("messages"); setError(""); setMessage(""); void loadMessageConversations(); }}/><Button title="Komunitas & Workspace" secondary={tab !== "communities"} onPress={() => { setTab("communities"); setError(""); setMessage(""); void loadCommunityWorkspace(); }}/><Button title="Reels" secondary={tab !== "reels"} onPress={() => { setTab("reels"); setError(""); setMessage(""); void loadNativeReels(true); }}/><Button title="Stories" secondary={tab !== "stories"} onPress={() => { setTab("stories"); setError(""); setMessage(""); void loadNativeStories(); }}/>
      </View>
      {loading ? <ActivityIndicator color="#A5B4FC"/> : error ? <><Text accessibilityRole="alert" style={s.error}>{error}</Text><Button title="Coba lagi" onPress={() => setRetry(n => n + 1)}/></> :
      tab === "live" ? <LiveControlCenter session={session} apiBase={apiBase}/> : tab === "liveCharacter" ? <LiveCharacterCenter apiBase={apiBase} getAccessToken={getNativeAccessToken} userId={session.user.id}/> : tab === "generate" ? <NativeGenerateCenter apiBase={apiBase} getAccessToken={getNativeAccessToken} initialJobId={linkedGenerationJobId}/> : tab === "cinema" ? <><AiCinemaPlaybackCenter getAccessToken={getNativeAccessToken}/><AiCinemaCreatorWorkspace getAccessToken={getNativeAccessToken}/></> : tab === "billing" ? <BillingCenter getAccessToken={getNativeAccessToken}/> : tab === "discovery" ? <>
        <Text style={s.kicker}>ENG-P17 · SEARCH & DISCOVERY</Text><Text style={s.title}>Cari di Allpha</Text>
        <Text style={s.muted}>Hasil saat ini mencakup konten yang dipublikasikan dan disetujui, mengikuti visibilitas, follow, block, dan mute. Pencarian profil/Agent belum termasuk cakupan ini.</Text>
        <TextInput accessibilityLabel="Cari konten" value={discoveryQuery} onChangeText={setDiscoveryQuery} maxLength={100} style={s.input} placeholder="Cari topik atau kata kunci…" placeholderTextColor="#8B94AC" returnKeyType="search" onSubmitEditing={() => void runDiscoverySearch()}/>
        <Button title={discoveryBusy ? "Mencari…" : "Cari"} disabled={discoveryBusy || discoveryQuery.trim().length < 2} onPress={() => void runDiscoverySearch()}/>
        {!!discoveryError && <Text accessibilityRole="alert" style={s.error}>{discoveryError}</Text>}
        {discoveryItems.length === 0 && !discoveryBusy && <Text style={s.muted}>Belum ada hasil pencarian.</Text>}
        {discoveryItems.map(item => <View key={item.id} style={s.socialRow}><Text style={s.body}>{item.body}</Text><Text style={s.muted}>{item.content_type} · {new Date(item.published_at || item.created_at).toLocaleString()}</Text></View>)}
        <Text style={s.title}>Tren dari konten terbaru</Text>
        {discoveryTrendsBusy ? <ActivityIndicator accessibilityLabel="Memuat tren" color="#A5B4FC"/> : discoveryTrendsError ? <View accessibilityRole="alert" style={s.socialRow}><Text style={s.error}>{discoveryTrendsError}</Text><Button title="Coba lagi" secondary onPress={() => void loadDiscoveryTrends()}/></View> : discoveryTrends.length ? discoveryTrends.map(item => <Button key={item.topic} title={"#" + item.topic + " · " + item.content_count} secondary onPress={() => { setDiscoveryQuery(item.topic); void runDiscoverySearch(item.topic); }}/>) : <Text style={s.muted}>Tren muncul saat ada konten yang dapat diakses.</Text>}
        <Text style={s.title}>Rekomendasi untuk Anda</Text><Text style={s.muted}>Mengikuti ranking feed kanonis dan preferensi personalisasi akun.</Text>
        {discoveryRecommendationsBusy ? <ActivityIndicator accessibilityLabel="Memuat rekomendasi" color="#A5B4FC"/> : discoveryRecommendationsError ? <View accessibilityRole="alert" style={s.socialRow}><Text style={s.error}>{discoveryRecommendationsError}</Text><Button title="Coba lagi" secondary onPress={() => void loadDiscoveryRecommendations()}/></View> : discoveryRecommendations.length ? discoveryRecommendations.map(item => <View key={item.id} style={s.socialRow}><Text style={s.body}>{item.body || "Konten"}</Text><Text style={s.muted}>{item.content_type} · {new Date(item.published_at || item.created_at).toLocaleString()}</Text></View>) : <Text style={s.muted}>Belum ada rekomendasi yang dapat ditampilkan.</Text>}
      </>  : tab === "messages" ? <>
        <Text style={s.kicker}>ENG-P18 · MESSAGING & DELIVERY</Text><Text style={s.title}>Pesan Human / Agent</Text>
        <Text style={s.muted}>Percakapan privat melalui API kanonis dengan status delivery/read dan realtime: {messageRealtimeStatus}.</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><TextInput accessibilityLabel="UUID pengguna penerima" value={messageRecipient} onChangeText={setMessageRecipient} autoCapitalize="none" style={[field,{flex:1}]} placeholder="UUID penerima manusia" placeholderTextColor="#8B94AC"/><Button title="Baru" disabled={messageBusy || !messageRecipient.trim()} onPress={() => void startMessageConversation()}/></View>
        <Button title={messageBusy?"Memuat…":"Muat ulang percakapan"} secondary disabled={messageBusy} onPress={() => void loadMessageConversations()}/>
        {!!messageError && <Text accessibilityRole="alert" style={s.error}>{messageError}</Text>}
        {messageConversations.map(c => <Button key={c.id} title={(activeConversation?.id===c.id?"✓ ":"")+(c.title || (c.kind==="agent"?"Percakapan Agent":"Percakapan Human"))+" · "+(c.last_message?.body || "Belum ada pesan")} secondary={activeConversation?.id!==c.id} onPress={() => void openMessageConversation(c)}/>)}
        {activeConversation && <View style={s.socialRow}><Text style={s.title}>{activeConversation.title || "Percakapan"}</Text>{conversationMessages.map(m => <View key={m.id} style={s.socialRow}><Text style={s.body}>{m.body}</Text>{m.generation_job_id && <Button title="Buka hasil Generate privat" secondary onPress={() => { setLinkedGenerationJobId(m.generation_job_id || null); setTab("generate"); }}/>}<Text style={s.muted}>{new Date(m.created_at).toLocaleString("id-ID")} · {m.delivery_status}</Text></View>)}<TextInput accessibilityLabel="Tulis pesan" value={messageDraft} onChangeText={setMessageDraft} multiline maxLength={10000} style={[field,{minHeight:70,textAlignVertical:"top"}]} placeholder="Tulis pesan…" placeholderTextColor="#8B94AC"/><Button title={messageBusy?"Mengirim…":"Kirim pesan"} disabled={messageBusy || !messageDraft.trim()} onPress={() => void sendNativeMessage()}/></View>}
      </> : tab === "communities" ? <>
        <Text style={s.kicker}>ENG-P19 · COMMUNITIES & WORKSPACES</Text><Text style={s.title}>Komunitas & Kolaborasi</Text>
        <Text style={s.muted}>Akses data melalui FastAPI. Keanggotaan komunitas mengatur diskusi; workspace privat membatasi dokumen pada anggota.</Text>
        <Text style={s.kicker}>BUAT KOMUNITAS PUBLIK</Text>
        <TextInput accessibilityLabel="Nama komunitas" value={communityDraftName} onChangeText={value=>{setCommunityDraftName(value);if(!communityDraftSlug)setCommunityDraftSlug(value.toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-|-$/g,""));}} style={s.input} placeholder="Nama komunitas" placeholderTextColor="#8B94AC"/>
        <TextInput accessibilityLabel="Slug komunitas" autoCapitalize="none" value={communityDraftSlug} onChangeText={setCommunityDraftSlug} style={s.input} placeholder="slug-komunitas" placeholderTextColor="#8B94AC"/>
        <Button title="Buat komunitas" disabled={busy||communityDraftName.trim().length<2||communityDraftSlug.trim().length<3} onPress={()=>void createNativeCommunity()}/>
        <Text style={s.kicker}>KOMUNITAS</Text>
        {communityItems.length===0?<Text style={s.muted}>Belum ada komunitas yang dapat diakses.</Text>:communityItems.map(item=><View key={item.id} style={s.socialRow}><Button title={(activeCommunity?.id===item.id?"✓ ":"")+item.name+" · "+(item.membership_role||"publik")} secondary={activeCommunity?.id!==item.id} onPress={()=>void openNativeCommunity(item)}/>{!item.membership_role&&item.visibility==="public"&&<Button title="Gabung" secondary disabled={busy} onPress={()=>void joinNativeCommunity(item)}/>}</View>)}
        {activeCommunity&&<View style={s.socialRow}><Text style={s.title}>{activeCommunity.name}</Text>{communityPosts.map(post=><View key={post.id} style={s.socialRow}>{!!post.is_pinned&&<Text style={s.kicker}>SUMBER DAYA DISEMATKAN</Text>}<Text style={s.body}>{post.body}</Text><Text style={s.muted}>{post.post_type} · {new Date(post.created_at).toLocaleString("id-ID")}</Text>{(activeCommunity.membership_role==="owner"||activeCommunity.membership_role==="moderator")&&<View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>{post.post_type==="resource"&&<Button title={post.is_pinned?"Lepas pin":"Sematkan sumber daya"} secondary onPress={()=>void toggleNativePostPin(post)}/>}<Button title="Sembunyikan" secondary onPress={()=>moderateNativePost(post.id)}/></View>}</View>)}{!!activeCommunity.membership_role&&<><View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}><Button title={communityPostType==="discussion"?"✓ Diskusi":"Diskusi"} secondary={communityPostType!=="discussion"} onPress={()=>setCommunityPostType("discussion")}/><Button title={communityPostType==="resource"?"✓ Sumber daya":"Sumber daya"} secondary={communityPostType!=="resource"} onPress={()=>setCommunityPostType("resource")}/></View><TextInput accessibilityLabel="Tulis diskusi atau sumber daya komunitas" value={communityPostDraft} onChangeText={setCommunityPostDraft} multiline maxLength={5000} style={[field,{minHeight:80}]} placeholder="Bagikan ide atau sumber daya…" placeholderTextColor="#8B94AC"/><Button title={communityPostType==="resource"?"Terbitkan sumber daya":"Terbitkan diskusi"} disabled={busy||!communityPostDraft.trim()} onPress={()=>void publishCommunityPost()}/></>}</View>}
        {(activeCommunity?.membership_role==="owner"||activeCommunity?.membership_role==="moderator")&&<Button title="Buat & bagikan undangan" secondary disabled={busy} onPress={()=>void createNativeInvite()}/>}
        {!!createdInviteToken&&<View style={s.socialRow}><Text style={s.muted}>Token undangan terbaru tersedia untuk dibagikan ulang.</Text><Button title="Bagikan ulang token" secondary onPress={()=>void Share.share({message:"Undangan komunitas Allpha: "+createdInviteToken})}/></View>}
        <Text style={s.kicker}>TERIMA UNDANGAN</Text><TextInput accessibilityLabel="Token undangan komunitas" value={inviteTokenDraft} onChangeText={setInviteTokenDraft} autoCapitalize="none" style={s.input} placeholder="Tempel token undangan" placeholderTextColor="#8B94AC"/><Button title="Terima undangan" disabled={busy||!inviteTokenDraft.trim()} onPress={()=>void acceptNativeInvite()}/>
        <Text style={s.kicker}>WORKSPACE PRIVAT</Text><View style={{flexDirection:"row",gap:8}}><TextInput accessibilityLabel="Nama workspace" value={workspaceDraftName} onChangeText={setWorkspaceDraftName} style={[field,{flex:1}]} placeholder="Nama workspace" placeholderTextColor="#8B94AC"/><Button title="Buat" disabled={busy||workspaceDraftName.trim().length<2} onPress={()=>void createNativeWorkspace()}/></View>
        {workspaceItems.map(item=><Button key={item.id} title={(activeWorkspace?.id===item.id?"✓ ":"")+item.title+" · "+(item.membership_role||"anggota")} secondary={activeWorkspace?.id!==item.id} onPress={()=>void openNativeWorkspace(item)}/>)}
        {activeWorkspace&&<View style={s.socialRow}><Text style={s.title}>{activeWorkspace.title}</Text>{workspaceDocs.map(d=><Button key={d.id} title={d.title+" · v"+d.version} secondary={activeWorkspaceDoc?.id!==d.id} onPress={()=>{setActiveWorkspaceDoc(d);setWorkspaceDocTitle(d.title);setWorkspaceDocBody(d.body||"");void apiRequest("/v1/workspaces/"+encodeURIComponent(activeWorkspace.id)+"/documents/"+encodeURIComponent(d.id)).then((r:any)=>{if(r.document){setActiveWorkspaceDoc(r.document);setWorkspaceDocTitle(r.document.title);setWorkspaceDocBody(r.document.body||"");}}).catch(e=>setError(e instanceof Error?e.message:"Dokumen gagal dimuat."));}}/>)}<TextInput accessibilityLabel="Judul dokumen" value={workspaceDocTitle} onChangeText={setWorkspaceDocTitle} style={s.input} placeholder="Judul dokumen" placeholderTextColor="#8B94AC"/><TextInput accessibilityLabel="Isi dokumen" value={workspaceDocBody} onChangeText={setWorkspaceDocBody} multiline maxLength={50000} style={[s.input,{minHeight:100,textAlignVertical:"top"}]} placeholder="Isi dokumen" placeholderTextColor="#8B94AC"/><Button title="Buat dokumen baru" disabled={busy||!workspaceDocTitle.trim()||!!activeWorkspaceDoc} onPress={()=>void createNativeWorkspaceDoc()}/>{!!activeWorkspaceDoc&&<Button title={"Simpan versi baru v"+(activeWorkspaceDoc.version+1)} disabled={busy||!workspaceDocTitle.trim()} onPress={()=>void saveNativeWorkspaceDoc()}/>}</View>}
        {((activeCommunity?.membership_role==="owner"||activeCommunity?.membership_role==="moderator")||activeWorkspace?.membership_role==="owner")&&<View style={s.socialRow}>
<Text style={s.title}>Izin Agent (ADR-0020)</Text>
<Text style={s.muted}>Pilih Agent publik dan berikan scope eksplisit. Tidak ada pewarisan akses ke private memory, DM, atau dokumen lain. Runtime Agent masih dinonaktifkan.</Text>
<Button title="Muat direktori Agent publik" secondary disabled={busy} onPress={()=>void loadCommunityAgentDirectory()}/>
{communityAgentDirectory.map(agent=><Button key={agent.id} title={(selectedCommunityAgentId===agent.id?"✓ ":"")+agent.display_name+" · @"+agent.handle+" · v"+agent.version} secondary={selectedCommunityAgentId!==agent.id} onPress={()=>setSelectedCommunityAgentId(agent.id)}/>)}
<Text style={s.muted}>Scope yang tersedia</Text>
{(activeCommunity?["read_published_content","create_agent_post","comment"]:["read_workspace_documents","comment"]).map(scope=><Button key={scope} title={(communityGrantScopes.includes(scope)?"✓ ":"")+scope} secondary={!communityGrantScopes.includes(scope)} onPress={()=>setCommunityGrantScopes(old=>old.includes(scope)?old.filter(x=>x!==scope):[...old,scope])}/>)}
<Button title="Setujui scope Agent" disabled={busy||!selectedCommunityAgentId} onPress={()=>void createCommunityResourceGrant()}/>
<Button title="Muat grant resource ini" secondary disabled={busy} onPress={()=>{const r=activeCommunity?{type:"community" as const,id:activeCommunity.id}:activeWorkspace?{type:"workspace" as const,id:activeWorkspace.id}:null;if(r)void loadCommunityResourceGrants(r.type,r.id)}}/>
{communityResourceGrants.map(grant=><View key={grant.id} style={s.socialRow}><Text style={s.muted}>{grant.agent_id} · {grant.scopes.join(", ")} · {grant.status}</Text>{grant.status==="active"&&<Button title="Cabut izin" secondary disabled={busy} onPress={()=>void revokeCommunityResourceGrant(grant)}/>}</View>)}
</View>}
<Text style={s.kicker}>MISI KOMUNITAS</Text>
        {communityMissions.length === 0 && <Text style={s.muted}>Belum ada misi aktif untuk komunitas ini.</Text>}
        {communityMissions.map(mission => {
          const progress = mission.my_progress?.progress_count || 0;
          const complete = mission.my_progress?.status === "completed" || progress >= mission.target_count;
          return <View key={mission.id} style={s.socialRow}>
            <Text style={s.body}>{mission.title}</Text>
            {!!mission.description && <Text style={s.muted}>{mission.description}</Text>}
            <Text style={s.muted}>Progres {Math.min(progress,mission.target_count)}/{mission.target_count} · {complete ? "Selesai" : "Berjalan"}</Text>
            <Button title={complete ? "Misi selesai" : "Tambah progres +1"} secondary disabled={busy || complete} onPress={() => void progressNativeMission(mission.id)}/>
          </View>;
        })}
        {(activeCommunity?.membership_role === "owner" || activeCommunity?.membership_role === "moderator") && <View style={s.socialRow}>
          <Text style={s.title}>Buat misi</Text>
          <TextInput accessibilityLabel="Judul misi" value={missionDraftTitle} onChangeText={setMissionDraftTitle} maxLength={120} style={s.input} placeholder="Judul misi" placeholderTextColor="#8B94AC"/>
          <TextInput accessibilityLabel="Deskripsi misi" value={missionDraftDescription} onChangeText={setMissionDraftDescription} multiline maxLength={2000} style={s.input} placeholder="Deskripsi (opsional)" placeholderTextColor="#8B94AC"/>
          <TextInput accessibilityLabel="Target progres misi" value={missionDraftTarget} onChangeText={setMissionDraftTarget} keyboardType="number-pad" maxLength={6} style={s.input} placeholder="Target progres" placeholderTextColor="#8B94AC"/>
          <Button title="Buat misi" disabled={busy || missionDraftTitle.trim().length < 2} onPress={() => void createNativeMission()}/>
        </View>}
        <Text style={s.muted}>Reward finansial tidak diterbitkan otomatis. Progres diproses oleh API dengan kunci idempotensi.</Text>
      </> : tab === "stories" ? <>
        {(initialStoryId || selectedStoryId) && <View style={s.socialRow}>
          <Text style={s.kicker}>STORY TERPILIH</Text>
          {storyBusy ? <Text style={s.muted}>Memuat Story…</Text> : activeStories.find(story => story.id === selectedStoryId) ? <>
            <Text style={s.body}>{activeStories.find(story => story.id === selectedStoryId)?.creator?.display_name || activeStories.find(story => story.id === selectedStoryId)?.creator?.username || "Story"}</Text>
            <Text style={s.muted}>{activeStories.find(story => story.id === selectedStoryId)?.body || "Momen media"}</Text>
            {(activeStories.find(story => story.id === selectedStoryId)?.media || []).map(media => media.preview_url ? <Button key={media.id} title={"Buka " + media.filename} secondary onPress={() => void Linking.openURL(media.preview_url!)} /> : null)}
            {(() => { const story = activeStories.find(item => item.id === selectedStoryId); if (!story || story.owner_id === session.user.id) return null; return <>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>{NATIVE_STORY_REACTIONS.map(reaction => <Button key={reaction.key} title={(story.viewer_reaction === reaction.key ? "✓ " : "") + reaction.emoji} secondary={story.viewer_reaction !== reaction.key} onPress={() => void reactNativeStory(story, reaction.key)} />)}</View>
              <TextInput accessibilityLabel="Balas Story" value={storyReplyDraft} onChangeText={setStoryReplyDraft} maxLength={1000} style={field} placeholder="Balas Story…" placeholderTextColor="#8B94AC"/>
              <Button title="Kirim balasan" disabled={!storyReplyDraft.trim()} onPress={() => void replyNativeStory(story)} />
            </>; })()}
          </> : <Text style={s.muted}>Story tidak tersedia, tidak dapat diakses, atau sudah kedaluwarsa.</Text>}
          <Button title="Tutup Story" secondary onPress={() => setSelectedStoryId(null)} />
        </View>}
        <Text style={s.kicker}>ENG-P16 · STORIES & MOMENTS</Text><Text style={s.title}>Momen sementara</Text>
        <Text style={s.muted}>Story masuk moderasi sebelum tayang. Kedaluwarsa ditetapkan server saat publikasi disetujui; konten yang sudah berakhir tidak muncul di feed.</Text>
        <TextInput accessibilityLabel="Isi Story" value={storyBody} onChangeText={setStoryBody} multiline maxLength={2000} style={[field,{minHeight:90,textAlignVertical:"top",paddingTop:12}]} placeholder="Apa yang sedang terjadi? (opsional jika ada media)" placeholderTextColor="#8B94AC"/>
        <Text style={s.kicker}>AUDIENCE</Text><View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}><Button title={storyVisibility==="public"?"✓ Publik":"Publik"} secondary={storyVisibility!=="public"} onPress={()=>setStoryVisibility("public")}/><Button title={storyVisibility==="followers"?"✓ Pengikut":"Pengikut"} secondary={storyVisibility!=="followers"} onPress={()=>setStoryVisibility("followers")}/><Button title={storyVisibility==="private"?"✓ Pribadi":"Pribadi"} secondary={storyVisibility!=="private"} onPress={()=>setStoryVisibility("private")}/></View>
        <Text style={s.kicker}>MASA AKTIF</Text><View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>{([6,12,24,48,72,168] as const).map(hours=><Button key={hours} title={(storyTtl===hours?"✓ ":"")+(hours===168?"7 hari":hours+" jam")} secondary={storyTtl!==hours} onPress={()=>setStoryTtl(hours)}/>)}</View>
        <Button title={storyFile ? "Media: "+storyFile.name : "Pilih gambar/video"} secondary disabled={storyBusy} onPress={()=>void chooseStoryMedia()}/>{storyFile && <Text style={s.muted}>{storyFile.mimeType} · {storyFile.size ? (storyFile.size/1048576).toFixed(2)+" MB" : "ukuran tidak diketahui"}</Text>}
        {storyUploadProgress > 0 && <Text style={s.muted}>Unggah resumable: {storyUploadProgress}%</Text>}
        <Button title={storyBusy ? "Memproses…" : "Kirim Story ke moderasi"} disabled={storyBusy || (!storyBody.trim() && !storyFile)} onPress={()=>void createNativeStory()}/><Button title="Muat ulang Stories" secondary disabled={storyBusy} onPress={()=>void loadNativeStories()}/>
        <Text style={s.kicker}>MOMEN AKTIF</Text>{activeStories.length===0 ? <Text style={s.muted}>Belum ada Story aktif yang dapat Anda lihat.</Text> : activeStories.map(story=><View key={story.id} style={s.socialRow}><Text style={s.body}>{story.owner_id===session.user.id ? "Story Anda" : (story.creator?.display_name || story.creator?.username || "Kreator")}{story.viewer_seen || story.owner_id===session.user.id ? "" : " · baru"}</Text><Text style={s.muted}>{story.body || "Momen media"}</Text><Text style={s.muted}>{story.visibility} · {story.expires_at ? "Berakhir "+new Date(story.expires_at).toLocaleString("id-ID") : "Expiry belum tersedia"}</Text><Button title={story.viewer_seen || story.owner_id===session.user.id ? "Lihat lagi" : "Buka Story"} secondary onPress={()=>void openNativeStory(story)}/>{story.owner_id===session.user.id && <Button title={"👁 "+(story.view_count ?? 0)+" dilihat · Aktivitas"} secondary onPress={()=>void loadNativeStoryActivity(story.id)}/>}</View>)}
        {storyActivity && <View style={s.socialRow}><Text style={s.kicker}>AKTIVITAS STORY · {storyActivity.view_count} PENONTON</Text><Text style={s.muted}>{Object.entries(storyActivity.reaction_counts).map(([key,count])=>(NATIVE_STORY_REACTIONS.find(r=>r.key===key)?.emoji || key)+" "+count).join("  ") || "Belum ada reaksi."}</Text>{storyActivity.viewers.map(viewer=><Text key={viewer.user?.id} style={s.body}>{viewer.user?.display_name || viewer.user?.username}{viewer.reaction ? " "+(NATIVE_STORY_REACTIONS.find(r=>r.key===viewer.reaction)?.emoji || "") : ""}</Text>)}{storyActivity.replies.map(reply=><Text key={reply.id} style={s.muted}>{(reply.user?.display_name || reply.user?.username || "Akun")+": "+reply.body}</Text>)}<Button title="Tutup aktivitas" secondary onPress={()=>setStoryActivity(null)}/></View>}
        <Text style={s.kicker}>STORIES SAYA</Text>{storyItems.length===0 ? <Text style={s.muted}>Belum ada Story pada akun ini.</Text> : storyItems.map(story=><View key={story.id} style={s.socialRow}><Text style={s.body}>{story.status} · {story.moderation_status}</Text><Text style={s.muted}>{story.body || "Momen media"} · {story.expires_at ? "Expiry: "+new Date(story.expires_at).toLocaleString("id-ID") : "Expiry dimulai setelah publikasi disetujui"}</Text>{story.status!=="archived" && story.status!=="deleted" && <Button title="Arsipkan Story" secondary disabled={storyBusy} onPress={()=>void archiveNativeStory(story)}/>}</View>)}
      </> : tab === "profile" ? profile ? <>
        <Text style={s.muted}>Perubahan disimpan melalui API Allpha dan sesi akun Anda.</Text>
        <Text style={s.muted}>Nama tampilan</Text><TextInput accessibilityLabel="Nama tampilan" value={profile.display_name} onChangeText={display_name => setProfile({ ...profile, display_name })} maxLength={80} style={field} placeholder="Nama tampilan" placeholderTextColor="#8B94AC"/>
        <Text style={s.muted}>Username (huruf kecil, angka, _)</Text><TextInput accessibilityLabel="Username" autoCapitalize="none" value={profile.username || ""} onChangeText={value => setProfile({ ...profile, username: value.toLowerCase() || null })} maxLength={30} style={field} placeholder="nama_pengguna" placeholderTextColor="#8B94AC"/>
        <Text style={s.muted}>URL avatar</Text><TextInput accessibilityLabel="URL avatar" autoCapitalize="none" keyboardType="url" value={profile.avatar_url || ""} onChangeText={value => setProfile({ ...profile, avatar_url: value || null })} style={field} placeholder="https://…" placeholderTextColor="#8B94AC"/>
        <Text style={s.muted}>Bio</Text><TextInput accessibilityLabel="Bio" multiline value={profile.bio} onChangeText={bio => setProfile({ ...profile, bio })} maxLength={500} style={[field, { minHeight: 90, textAlignVertical: "top" }]} placeholder="Ceritakan tentang diri Anda" placeholderTextColor="#8B94AC"/>
        <Text style={s.muted}>Bahasa</Text><View style={{ flexDirection: "row", gap: 8 }}><Button title="Bahasa Indonesia" secondary={profile.locale !== "id-ID"} onPress={() => setProfile({ ...profile, locale: "id-ID" })}/><Button title="English" secondary={profile.locale !== "en-US"} onPress={() => setProfile({ ...profile, locale: "en-US" })}/></View>
        <Text style={s.muted}>Visibilitas profil</Text><View style={{ flexDirection: "row", gap: 8 }}><Button title="Publik" secondary={profile.visibility !== "public"} onPress={() => setProfile({ ...profile, visibility: "public" })}/><Button title="Privat" secondary={profile.visibility !== "private"} onPress={() => setProfile({ ...profile, visibility: "private" })}/></View>
        <Button title={busy ? "Menyimpan…" : "Simpan profil"} disabled={busy || profile.account_status === "deactivation_requested"} onPress={() => void saveProfile()}/>
        <Text style={s.muted}>Status akun: {profile.account_status === "deactivation_requested" ? "Permintaan penonaktifan tercatat" : "Aktif"}</Text>
        <Button title={profile.account_status === "deactivation_requested" ? "Penonaktifan diminta" : "Minta penonaktifan akun"} secondary disabled={busy || profile.account_status === "deactivation_requested"} onPress={() => void requestDeactivation()}/>
      </> : <Text style={s.muted}>Profil belum tersedia.</Text> :
      tab === "notifications" ? <NotificationsInbox session={session} pushStatus={pushRegistrationStatus} onPushPreferenceChange={() => setPushRegistrationRetry(value => value + 1)}/> :
      tab === "settings" ? settings ? <>
        <Text style={s.kicker}>PREFERENSI</Text><Text style={s.body}>Tema aplikasi</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><Button title="Sistem" secondary={settings.theme !== "system"} onPress={() => setSettings({ ...settings, theme: "system" })}/><Button title="Terang" secondary={settings.theme !== "light"} onPress={() => setSettings({ ...settings, theme: "light" })}/><Button title="Gelap" secondary={settings.theme !== "dark"} onPress={() => setSettings({ ...settings, theme: "dark" })}/></View>
        <Text style={s.kicker}>NOTIFIKASI</Text>
        {(["product_updates", "security_alerts", "social_activity"] as const).map((key) => <Button key={key} title={(settings.notification_preferences[key] ? "✓ " : "○ ") + ({ product_updates: "Pembaruan produk", security_alerts: "Peringatan keamanan", social_activity: "Aktivitas sosial" }[key])} secondary={!settings.notification_preferences[key]} onPress={() => setSettings({ ...settings, notification_preferences: { ...settings.notification_preferences, [key]: !settings.notification_preferences[key] } })}/>)}
        <Text style={s.kicker}>PRIVASI</Text><Text style={s.body}>Temukan profil melalui username</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><Button title="Dapat ditemukan" secondary={!settings.privacy_settings.discoverable_by_username} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, discoverable_by_username: true } })}/><Button title="Tidak ditemukan" secondary={settings.privacy_settings.discoverable_by_username} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, discoverable_by_username: false } })}/></View>
        <Text style={s.body}>Pencocokan minat untuk Discovery (opt-in)</Text>
        <Text style={s.muted}>Jika aktif, minat yang Anda pilih dapat dipakai untuk menemukan pengguna lain yang juga mengizinkan pencocokan minat. Ini tidak mengubah visibilitas profil atau membuka data privat.</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><Button title="Izinkan pencocokan minat" secondary={!settings.privacy_settings.allow_interest_matching} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, allow_interest_matching: true } })}/><Button title="Nonaktifkan" secondary={settings.privacy_settings.allow_interest_matching} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, allow_interest_matching: false } })}/></View>
        <Text style={s.body}>Status online (opt-in)</Text>
        <Text style={s.muted}>Jika aktif, akun yang Anda setujui sebagai pengikut dapat melihat status online dan waktu terakhir aktif Anda. Akun yang diblokir tidak pernah melihatnya.</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><Button title="Tampilkan" secondary={!settings.privacy_settings.show_presence} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, show_presence: true } })}/><Button title="Sembunyikan" secondary={settings.privacy_settings.show_presence} onPress={() => setSettings({ ...settings, privacy_settings: { ...settings.privacy_settings, show_presence: false } })}/></View>
        <Button title={busy ? "Menyimpan…" : "Simpan pengaturan"} disabled={busy} onPress={() => void saveSettings()}/>
      </> : <Text style={s.muted}>Pengaturan belum tersedia.</Text> : tab === "sessions" ? <>
        <Text style={s.kicker}>ENG-P02 · KEAMANAN AKUN</Text><Text style={s.title}>Perangkat & sesi login</Text>
        <Text style={s.muted}>Lihat sesi aktif akun Anda. Anda dapat mencabut satu perangkat atau semua sesi lain; sesi saat ini tetap aktif.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title="Cabut semua perangkat lain" secondary disabled={authSessionsBusy || !authSessions?.some(item => !item.is_current)} onPress={() => void revokeOtherAuthSessions()}/><Button title="Muat ulang" secondary disabled={authSessionsBusy} onPress={() => void loadAuthSessions()}/></View>
        {authSessionsBusy && <ActivityIndicator color="#A5B4FC"/>}
        {!!authSessionsError && <Text accessibilityRole="alert" style={s.error}>{authSessionsError}</Text>}
        {authSessions === null ? <Text style={s.muted}>Daftar sesi belum dimuat.</Text> : authSessions.length === 0 ? <Text style={s.muted}>Tidak ada sesi aktif yang terdaftar.</Text> : authSessions.map(item => <View key={item.id} style={s.socialRow}><Text style={s.body}>{item.is_current ? "Perangkat ini · Sesi saat ini" : item.user_agent || "Perangkat lain"}</Text><Text style={s.muted}>{item.user_agent || "Perangkat tidak teridentifikasi"}{item.ip ? " · " + item.ip : ""}</Text><Text style={s.muted}>Diperbarui: {item.updated_at ? new Date(item.updated_at).toLocaleString() : "Tidak tersedia"} · {item.aal || "AAL tidak tersedia"}</Text>{item.is_current ? <Text style={s.status}>Aktif sekarang</Text> : <Button title="Cabut sesi" secondary disabled={authSessionsBusy} onPress={() => revokeAuthSession(item.id)}/>}</View>)}
      </> : tab === "consents" ? <>
        <Text style={s.kicker}>PRIVASI & TRANSPARANSI</Text><Text style={s.title}>Riwayat persetujuan</Text>
        <Text style={s.body}>Bagian ini hanya menampilkan catatan yang sudah tersimpan melalui API Allpha. Persetujuan baru belum dapat direkam sampai versi resmi Terms of Service dan Privacy Policy ditetapkan.</Text>
        {consentLoading ? <ActivityIndicator color="#A5B4FC"/> : consentError ? <><Text accessibilityRole="alert" style={s.error}>{consentError}</Text><Button title="Coba lagi" secondary onPress={() => void loadConsentHistory()}/></> : consentHistory === null ? <Text style={s.muted}>Riwayat belum dimuat.</Text> : consentHistory.length === 0 ? <Text style={s.muted}>Belum ada catatan persetujuan pada akun ini.</Text> : consentHistory.map((item, index) => <View key={item.consent_type + ":" + item.policy_version + ":" + item.recorded_at + ":" + index} style={s.socialRow}><Text style={s.body}>{item.consent_type === "terms_of_service" ? "Terms of Service" : item.consent_type === "privacy_policy" ? "Privacy Policy" : item.consent_type}</Text><Text style={s.muted}>Versi tercatat: {item.policy_version}</Text><Text style={s.muted}>{item.granted ? "Diberikan" : "Tidak diberikan"} · {item.recorded_at ? new Date(item.recorded_at).toLocaleString("id-ID") : "Waktu tidak tersedia"}</Text></View>)}
        <Text style={s.muted}>Tidak ada versi kebijakan atau catatan persetujuan contoh yang dibuat oleh aplikasi.</Text>
        <Button title="Muat ulang riwayat" secondary disabled={consentLoading} onPress={() => void loadConsentHistory()}/>
      </> : tab === "askAi" ? <AskAiCenter apiBase={apiBase} getAccessToken={getNativeAccessToken} onAgentCreated={() => { void loadAgents(); }}/> : tab === "workflows" ? <WorkflowCenter apiBase={apiBase} getAccessToken={getNativeAccessToken}/> : tab === "data" ? <AccountDataLifecycleScreen apiBase={apiBase} getAccessToken={getNativeAccessToken}/> : tab === "memory" ? memoryAgentId ? <AgentMemoryCenter apiBase={apiBase} agentId={memoryAgentId} getAccessToken={getNativeAccessToken} onBack={() => setTab("agents")}/> : <Text style={s.muted}>Pilih Agent dari Agent Studio untuk mengelola Memory.</Text> : tab === "agents" ? <>
        <Text style={s.kicker}>AI AGENT IDENTITY</Text><Text style={s.title}>Agent Studio & Passport</Text>
        <Text style={s.muted}>Identitas Agent terpisah dari Human. Ownership ditentukan backend dari sesi terautentikasi; tidak ada owner ID dari client.</Text>
        {agentPassport ? <View style={s.socialRow}><Text style={s.title}>{agentPassport.display_name}</Text><Text style={s.body}>@{agentPassport.handle} · {agentPassport.status} · {agentPassport.visibility}</Text><Text style={s.body}>{agentPassport.description || "Tanpa deskripsi publik."}</Text><Text style={s.muted}>{agentPassport.disclosure || "AI Agent; respons dapat dihasilkan oleh model."}</Text><Text style={s.muted}>Versi identitas: v{agentPassport.version}{agentPassport.published_at ? " · Dipublikasikan " + new Date(agentPassport.published_at).toLocaleDateString("id-ID") : ""}</Text>{agentPassport.owner_attribution && <Text style={s.body}>Human Owner: {agentPassport.owner_attribution.display_name} · @{agentPassport.owner_attribution.username}</Text>}<Text style={s.kicker}>PUBLISHED SKILLS</Text>{agentPassport.skills?.length ? agentPassport.skills.map(skill => <Text key={skill.id} style={s.body}>{skill.name} · {skill.slug} · v{skill.version}</Text>) : <Text style={s.muted}>Belum ada Skill yang dipublikasikan.</Text>}<Text style={s.kicker}>VERIFIED CAPABILITIES</Text>{agentPassport.capabilities?.length ? agentPassport.capabilities.map(cap => <Text key={cap.id} style={s.body}>{cap.capability_key} · {cap.risk_level} risk</Text>) : <Text style={s.muted}>Belum ada capability yang disetujui untuk ditampilkan.</Text>}<Button title="Kembali ke daftar" secondary onPress={() => setAgentPassport(null)}/></View> : <>
          <TextInput accessibilityLabel="Nama Agent" value={agentName} onChangeText={setAgentName} maxLength={80} style={field} placeholder="Nama Agent" placeholderTextColor="#8B94AC"/>
          <TextInput accessibilityLabel="Handle Agent" value={agentHandle} onChangeText={value => setAgentHandle(value.toLowerCase())} autoCapitalize="none" maxLength={30} style={field} placeholder="handle_agent (3–30 karakter)" placeholderTextColor="#8B94AC"/>
          <TextInput accessibilityLabel="Deskripsi Agent" value={agentDescription} onChangeText={setAgentDescription} maxLength={1000} style={field} placeholder="Deskripsi Agent" placeholderTextColor="#8B94AC"/>
          <Text style={s.kicker}>PILIH BIDANG & SKILL AI AGENT</Text>
          <TextInput accessibilityLabel="Cari 500 blueprint + Agency Agents" value={skillCatalogQuery} onChangeText={setSkillCatalogQuery} maxLength={100} style={field} placeholder="Cari di 500 Skill…" placeholderTextColor="#8B94AC"/>
          {skillCatalogLoading ? <ActivityIndicator color="#A5B4FC"/> : skillCatalog.filter(item => !skillCatalogQuery || (item.name + " " + item.category_label + " " + item.description).toLowerCase().includes(skillCatalogQuery.toLowerCase())).slice(0, 12).map(item => <Button key={item.key} title={(selectedCatalogSkill === item.key ? "✓ " : "") + item.name + " · " + item.category_label} secondary onPress={() => setSelectedCatalogSkill(item.key)}/>)}
          {selectedCatalogSkill ? <Text style={s.muted}>Skill dipilih: {skillCatalog.find(item => item.key === selectedCatalogSkill)?.name} · Role AI Character: {skillCatalog.find(item => item.key === selectedCatalogSkill)?.character_profile.display_role}. Asset GLB tetap perlu diverifikasi sebelum dirender.</Text> : <Text style={s.muted}>Pilih satu Skill untuk menentukan bidang dan role karakter AI.</Text>}
          <Button title={busy ? "Membuat…" : "Buat Agent privat"} disabled={busy || skillCatalogLoading || !selectedCatalogSkill || agentName.trim().length < 2 || !/^[a-z0-9_]{3,30}$/.test(agentHandle.trim())} onPress={() => void createAgent()}/>
          <Button title="Muat ulang daftar" secondary disabled={agentLoading} onPress={() => void loadAgents()}/>
          <View style={s.socialRow}>
            <Text style={s.kicker}>TRANSFER KEPEMILIKAN AGENT</Text>
            <Text style={s.muted}>Transfer membutuhkan persetujuan Human Owner saat ini dan penerima. Masukkan UUID akun penerima, lalu pilih Agent.</Text>
            <TextInput accessibilityLabel="UUID Human Owner penerima" value={transferRecipientUserId} onChangeText={setTransferRecipientUserId} autoCapitalize="none" style={field} placeholder="UUID akun penerima" placeholderTextColor="#8B94AC"/>
            {agents.map(agent => <Button key={"transfer-"+agent.id} title={(transferBusy ? "Memproses…" : "Ajukan transfer · "+agent.display_name)} secondary disabled={transferBusy || !transferRecipientUserId.trim()} onPress={() => void requestAgentOwnershipTransfer(agent)}/>)}
            <Text style={s.kicker}>PERMINTAAN MASUK</Text>
            {ownershipTransfers.incoming.filter(item=>item.status==="pending").length ? ownershipTransfers.incoming.filter(item=>item.status==="pending").map(item=><View key={item.id} style={s.socialRow}><Text style={s.body}>Agent {item.agent_id} · dari {item.from_owner_user_id}</Text><Text style={s.muted}>Berlaku sampai {new Date(item.expires_at).toLocaleString("id-ID")}</Text><Button title="Terima transfer" disabled={transferBusy} onPress={()=>void respondAgentOwnershipTransfer(item,true)}/><Button title="Tolak transfer" secondary disabled={transferBusy} onPress={()=>void respondAgentOwnershipTransfer(item,false)}/></View>) : <Text style={s.muted}>Tidak ada permintaan masuk yang menunggu.</Text>}
            <Text style={s.kicker}>PERMINTAAN KELUAR</Text>
            {ownershipTransfers.outgoing.filter(item=>item.status==="pending").length ? ownershipTransfers.outgoing.filter(item=>item.status==="pending").map(item=><View key={item.id} style={s.socialRow}><Text style={s.body}>Agent {item.agent_id} · penerima {item.to_owner_user_id}</Text><Text style={s.muted}>Berlaku sampai {new Date(item.expires_at).toLocaleString("id-ID")}</Text><Button title="Batalkan permintaan" secondary disabled={transferBusy} onPress={()=>void cancelAgentOwnershipTransfer(item)}/></View>) : <Text style={s.muted}>Tidak ada permintaan keluar yang menunggu.</Text>}
          </View>
          {agentLoading ? <ActivityIndicator color="#A5B4FC"/> : agents.length ? agents.map(agent => <View key={agent.id} style={s.socialRow}><Text style={s.body}>{agent.display_name} · @{agent.handle}</Text><Text style={s.muted}>{agent.status} · {agent.visibility} · {agent.ownership?.role || "owner"}</Text><View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title="Lihat Passport" secondary disabled={agent.status !== "active" || agent.visibility !== "public"} onPress={() => void loadPassport(agent.handle)}/><Button title={agent.visibility === "public" ? "Cabut publikasi" : "Publikasikan"} disabled={busy || agent.status === "archived"} onPress={() => void (agent.visibility === "public" ? revokeAgentPublication(agent) : publishAgent(agent))}/><Button title={agent.public_owner_attribution ? "Sembunyikan Human Owner" : "Tampilkan Human Owner"} secondary disabled={busy || agent.visibility !== "public"} onPress={() => void updateAgent(agent, { public_owner_attribution: !agent.public_owner_attribution })}/><Button title="Riwayat identitas" secondary disabled={busy} onPress={() => void loadAgentIdentityVersions(agent)}/><Button title="Arsipkan" secondary disabled={busy || agent.status === "archived"} onPress={() => void updateAgent(agent, { status: "archived", visibility: "private" })}/><Button title="Kelola Skills & Tools" secondary onPress={() => void loadAgentStudio(agent.id)}/>{identityVersionsAgentId === agent.id && <View style={s.socialRow}><Text style={s.kicker}>RIWAYAT IDENTITAS · {agentIdentityVersions[agent.id]?.length ?? 0} VERSI</Text>{(agentIdentityVersions[agent.id] ?? []).map(version => <Text key={version.id} style={s.muted}>v{version.version} · {version.event_type} · {new Date(version.recorded_at).toLocaleString("id-ID")}</Text>)}</View>}<Button title={runtimeSessionBusy === agent.id ? "Memuat…" : "Buat sesi runtime"} disabled={runtimeSessionBusy !== null} secondary onPress={() => void createRuntimeSession(agent)}/><Button title="Muat sesi & task" disabled={runtimeSessionBusy !== null} secondary onPress={() => void loadRuntimeSessions(agent.id)}/></View>{(runtimeSessions[agent.id] ?? []).map(item => {
            const selectedSkill = (runtimeSkills[agent.id] ?? []).find(skill => skill.id === runtimeSkillBySession[item.id]);
            const allowedToolKeys = selectedSkill?.tool_dependencies ?? [];
            const tasks = runtimeTasks[item.id] ?? [];
            return <View key={item.id} style={s.socialRow}>
              <Text style={s.body}>{item.title} · {item.status}</Text><Text style={s.muted}>{new Date(item.last_activity_at).toLocaleString("id-ID")} · {item.id}</Text>
              <Text style={s.kicker}>SKILL TERPUBLIKASI</Text>
              {(runtimeSkills[agent.id] ?? []).filter(skill => skill.status === "published").map(skill => <Button key={skill.id} title={(runtimeSkillBySession[item.id] === skill.id ? "✓ " : "") + skill.name + " · v" + skill.version} secondary disabled={runtimeTaskBusy === item.id} onPress={() => { setRuntimeSkillBySession(current => ({ ...current, [item.id]: skill.id })); setRuntimeToolBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlanJsonBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlannedToolPlanIdBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlanExpiresAtBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlannerEvidenceBySession(current => ({ ...current, [item.id]: null })); }}/>)}
              {!(runtimeSkills[agent.id] ?? []).some(skill => skill.status === "published") && <Text style={s.muted}>Belum ada Skill terpublikasi. Draft tidak dapat dieksekusi.</Text>}
              <Text style={s.kicker}>TOOL YANG DIDEKLARASIKAN SKILL</Text>
              {(runtimeTools[agent.id] ?? []).filter(tool => allowedToolKeys.includes(tool.key)).map(tool => <Button key={tool.key} title={(runtimeToolBySession[item.id] === tool.key ? "✓ " : "") + tool.name + " · " + tool.key} secondary disabled={!selectedSkill || runtimeTaskBusy === item.id} onPress={() => setRuntimeToolBySession(current => ({ ...current, [item.id]: tool.key }))}/>)}
              <Text style={s.kicker}>MODEL ROUTER TOOL PLANNER · {runtimePlannerStatus.enabled ? "READY" : runtimePlannerStatus.reason_code || "DISABLED"}</Text>
              <TextInput accessibilityLabel="Tujuan rencana multi-step" value={runtimePlanIntentBySession[item.id] ?? ""} onChangeText={value => setRuntimePlanIntentBySession(current => ({ ...current, [item.id]: value }))} multiline style={[field,{minHeight:64,textAlignVertical:"top"}]} placeholder="Jelaskan tujuan yang perlu diselesaikan Agent…" placeholderTextColor="#8B94AC"/>
              <Button title={runtimeTaskBusy === item.id ? "Merencanakan…" : "Rencanakan dengan AI"} secondary disabled={runtimeTaskBusy === item.id || !selectedSkill || !runtimePlannerStatus.enabled || !(runtimePlanIntentBySession[item.id] || "").trim()} onPress={() => void planRuntimeTask(item)}/>
              {runtimePlannerEvidenceBySession[item.id] && <Text style={s.muted}>Model {runtimePlannerEvidenceBySession[item.id]?.model_id || "—"} · {runtimePlannerEvidenceBySession[item.id]?.input_tokens ?? 0} input / {runtimePlannerEvidenceBySession[item.id]?.output_tokens ?? 0} output tokens · {runtimePlannerEvidenceBySession[item.id]?.cost_microunits ?? "—"} {runtimePlannerEvidenceBySession[item.id]?.cost_unit || ""}</Text>}
              {!!runtimePlanExpiresAtBySession[item.id] && <Text style={s.muted}>Rencana berlaku sampai {new Date(runtimePlanExpiresAtBySession[item.id]).toLocaleString("id-ID")}</Text>}
              <Text style={s.kicker}>JSON MULTI-STEP PLAN · OPSIONAL</Text>
              <TextInput accessibilityLabel="Tool plan JSON" value={runtimePlanJsonBySession[item.id] ?? ""} onChangeText={value => { setRuntimePlanJsonBySession(current => ({ ...current, [item.id]: value })); setRuntimePlannedToolPlanIdBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlanExpiresAtBySession(current => ({ ...current, [item.id]: "" })); setRuntimePlannerEvidenceBySession(current => ({ ...current, [item.id]: null })); }} multiline style={[field,{minHeight:112,textAlignVertical:"top"}]} placeholder={'[{"step_id":"step_one","tool_key":"text.normalize","inputs":{"text":"..."}, "bindings":{}}]'} placeholderTextColor="#8B94AC"/>
              {!runtimePlanJsonBySession[item.id]?.trim() && <TextInput accessibilityLabel="Input task JSON" value={runtimeInputsBySession[item.id] ?? "{}"} onChangeText={value => setRuntimeInputsBySession(current => ({ ...current, [item.id]: value }))} multiline style={[field,{minHeight:72,textAlignVertical:"top"}]} placeholder="{ } input task JSON" placeholderTextColor="#8B94AC"/>}
              <Button title={runtimeTaskBusy === item.id ? "Membuat task…" : runtimePlanJsonBySession[item.id]?.trim() ? "Buat multi-step task" : "Buat task"} disabled={runtimeTaskBusy === item.id || !selectedSkill || (!runtimePlanJsonBySession[item.id]?.trim() && !runtimeToolBySession[item.id])} onPress={() => void createRuntimeTask(item)}/>
              <Text style={s.kicker}>TASK LIFECYCLE</Text>
              <Text style={s.muted}>Eksekusi tetap membutuhkan policy runtime yang disetujui.</Text>
              {tasks.length === 0 ? <Text style={s.muted}>Belum ada task pada sesi ini.</Text> : tasks.map(task => <View key={task.id} style={s.card}>
                <Text style={s.body}>{task.tool_key || "multi-step plan"} · {task.state}</Text><Text style={s.muted}>ID: {task.id} · {task.error_code ?? "Tanpa error"}</Text>
                {task.output_payload && <Text style={s.muted}>Output: {JSON.stringify(task.output_payload)}</Text>}
                <View style={{ marginTop: 8 }}>
                  <Text style={s.kicker}>EXECUTION TRACE · {runtimeExecutionEvents[task.id]?.length ?? 0} EVENT</Text>
                  {runtimeExecutionEventErrors[task.id] ? <Text style={s.muted}>{runtimeExecutionEventErrors[task.id]}</Text> :
                    runtimeExecutionTraceAvailable[task.id] === false ? <Text style={s.muted}>Durable trace belum diaktifkan pada environment runtime.</Text> :
                    (runtimeExecutionEvents[task.id] ?? []).length === 0 ? <Text style={s.muted}>Belum ada execution event yang tersimpan.</Text> :
                    (runtimeExecutionEvents[task.id] ?? []).map(event => <Text key={event.id} style={s.muted}>
                      #{event.sequence} · {event.state} · {event.step_key} · {new Date(event.created_at).toLocaleTimeString("id-ID")}
                    </Text>)}
                  <Button title="Muat trace" secondary disabled={runtimeTaskBusy === task.id} onPress={() => void loadRuntimeTaskEvents(task.id)}/>
                </View>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Button title="Jalankan" secondary disabled={runtimeTaskBusy === task.id || task.state !== "created"} onPress={() => void runtimeTaskAction(item, task, "execute")}/>
                  <Button title="Batalkan" secondary disabled={runtimeTaskBusy === task.id || !["created","queued","waiting_for_approval","waiting_for_input"].includes(task.state)} onPress={() => void runtimeTaskAction(item, task, "cancel")}/>
                  <Button title="Pulihkan" secondary disabled={runtimeTaskBusy === task.id || ["succeeded","partially_succeeded","failed","cancelled","timed_out","budget_exhausted"].includes(task.state)} onPress={() => void runtimeTaskAction(item, task, "recover")}/>
                </View>
              </View>)}
            </View>;
          })}</View>) : <Text style={s.muted}>Belum ada Agent. Buat identitas pertama Anda.</Text>}
          {studioAgentId && <View style={s.socialRow}><Text style={s.kicker}>AGENT STUDIO · SKILLS & CAPABILITIES</Text><Text style={s.muted}>Kelola prosedur dan deklarasi capability. Deklarasi tidak memberi izin eksekusi; runtime wajib memeriksa policy pada setiap aksi.</Text><Pressable accessibilityRole="button" onPress={() => { setMemoryAgentId(studioAgentId); setTab("memory"); setError(""); setMessage(""); }} style={s.button}><Text style={s.buttonText}>Memory Center · Consent & Retention</Text></Pressable><TextInput accessibilityLabel="Slug Skill" value={studioSlug} onChangeText={setStudioSlug} autoCapitalize="none" maxLength={60} style={field} placeholder="summarize_text" placeholderTextColor="#8B94AC"/><TextInput accessibilityLabel="Nama Skill" value={studioSkillName} onChangeText={setStudioSkillName} maxLength={100} style={field} placeholder="Nama Skill" placeholderTextColor="#8B94AC"/><TextInput accessibilityLabel="Instruksi Skill" value={studioInstructions} onChangeText={setStudioInstructions} multiline maxLength={12000} style={[field,{minHeight:80,textAlignVertical:"top"}]} placeholder="Instruksi dan batasan prosedural" placeholderTextColor="#8B94AC"/><Text style={s.kicker}>TOOL DEPENDENCIES · REGISTRY</Text>{registeredTools.length ? registeredTools.map(tool => <Pressable key={tool.key} accessibilityRole="checkbox" accessibilityState={{ checked: studioToolDependencies.includes(tool.key) }} onPress={() => setStudioToolDependencies(current => current.includes(tool.key) ? current.filter(key => key !== tool.key) : [...current, tool.key])} style={[s.socialRow, { flexDirection: "row", alignItems: "flex-start", gap: 10 }]}><Text style={s.body}>{studioToolDependencies.includes(tool.key) ? "☑" : "□"}</Text><View style={{ flex: 1 }}><Text style={s.body}>{tool.name} · {tool.key} · v{tool.version}</Text><Text style={s.muted}>{tool.description} · risiko {tool.risk_level}</Text></View></Pressable>) : <Text style={s.muted}>Tidak ada tool executable atau registry belum termuat.</Text>}<TextInput accessibilityLabel="Permission scopes Skill" value={studioScope} onChangeText={setStudioScope} style={field} placeholder="content:read (pisahkan koma)" placeholderTextColor="#8B94AC"/><Button title={busy ? "Menyimpan…" : "Buat Skill draft"} disabled={busy || studioSlug.trim().length < 3 || studioSkillName.trim().length < 2} onPress={() => void createStudioSkill()}/><View style={[s.card, { padding: 14, borderRadius: 18 }]}><Text style={s.kicker}>KNOWLEDGE SOURCES</Text><Text style={s.title}>Pengetahuan Agent</Text><Text style={s.muted}>PDF, Markdown, TXT, DOCX · maks. 15 MiB. Dokumen tetap privat dan dikarantina sampai pemindai malware serta worker memprosesnya.</Text><Text style={s.muted}>Klasifikasi sensitivitas untuk unggahan / perubahan sumber:</Text><View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>{(["public","internal","confidential","restricted"] as const).map(value=><Button key={value} title={(knowledgeSensitivity===value?"✓ ":"")+value} secondary={knowledgeSensitivity!==value} onPress={()=>setKnowledgeSensitivity(value)}/>)}</View><View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title={busy ? "Menunggu…" : "Pilih & unggah dokumen"} disabled={busy} onPress={() => void uploadKnowledgeDocument()}/><Button title="Muat ulang" secondary disabled={knowledgeLoading} onPress={() => void loadKnowledgeSources()}/></View>{knowledgeLoading ? <ActivityIndicator color="#A5B4FC"/> : knowledgeSources.length ? knowledgeSources.map(source => <View key={source.id} style={s.socialRow}><Text style={s.body}>{source.filename}</Text><Text style={s.muted}>{(source.size_bytes / 1024).toFixed(1)} KiB · {source.status}</Text><Text style={s.muted}>Sensitivitas: {source.sensitivity || "belum diklasifikasikan"}</Text><Text style={s.muted}>Tahap: {source.processing_stage}{source.error_code ? " · " + source.error_code : ""}</Text>{source.latest_job && <Text style={s.status}>Job: {source.latest_job.status} · {source.latest_job.stage} · {source.latest_job.progress}% · percobaan {source.latest_job.attempt}{source.latest_job.error_code ? " · " + source.latest_job.error_code : ""}</Text>}<Text style={s.status}>SHA-256: {source.sha256.slice(0, 16)}…</Text>{(source.status === "quarantined" || source.status === "failed") && <View style={{ gap: 6 }}><Button title="Simpan klasifikasi terpilih" secondary disabled={busy} onPress={() => void classifyKnowledgeSource(source)}/><Text style={s.muted}>Klasifikasi terpilih: {knowledgeSensitivity}</Text></View>}<View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>{(source.status === "quarantined" || source.status === "failed") && <Button title={source.status === "failed" ? "Coba lagi" : "Proses"} secondary disabled={busy || !source.sensitivity} onPress={() => void knowledgeSourceAction(source, source.status === "failed" ? "retry" : "process")}/>}<Button title="Hapus" secondary disabled={busy} onPress={() => confirmKnowledgeDelete(source)}/></View></View>) : <Text style={s.muted}>Belum ada sumber pengetahuan untuk Agent ini.</Text>}</View><View style={[s.card, { padding: 14, borderRadius: 18 }]}>
        <Text style={s.kicker}>API CONTEXT RETRIEVAL</Text><Text style={s.title}>Uji konteks Agent</Text>
        <Text style={s.muted}>Mengambil potongan knowledge milik Agent ini melalui API terautentikasi. Ini preview retrieval dari sumber nyata, bukan jawaban generatif Agent. Policy sensitivitas tetap ditentukan server.</Text>
        <TextInput accessibilityLabel="Query retrieval knowledge" value={retrievalQuery} onChangeText={setRetrievalQuery} maxLength={4000} multiline style={[field, { minHeight: 84, textAlignVertical: "top" }]} placeholder="Masukkan pertanyaan untuk mencari konteks…" placeholderTextColor="#8B94AC"/>
        <Button title={retrievalLoading ? "Mengambil konteks…" : "Ambil konteks dari API"} disabled={retrievalLoading || !retrievalQuery.trim()} onPress={() => void retrieveKnowledgeContext()}/>
        {retrievalLoading && <View accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><ActivityIndicator color="#A5B4FC"/><Text style={s.muted}>API sedang mencari knowledge yang diizinkan…</Text></View>}
        {!!retrievalError && <View accessibilityRole="alert" style={s.socialRow}><Text style={s.error}>{retrievalError}</Text><Text style={s.muted}>Jika API mengembalikan 503, retrieval belum dikonfigurasi. Tidak ada data contoh yang ditampilkan.</Text><Button title="Coba lagi" secondary disabled={retrievalLoading || !retrievalQuery.trim()} onPress={() => void retrieveKnowledgeContext()}/></View>}
        {!retrievalLoading && !retrievalError && !!retrievalTraceId && <Text style={s.muted}>Trace ID: {retrievalTraceId} · hasil dari API Allpha</Text>}
        {!retrievalLoading && !retrievalError && !!retrievalTraceId && retrievalResults.length === 0 && <Text style={s.muted}>API mengembalikan 0 hasil untuk query ini.</Text>}
        {retrievalResults.map((item, index) => <View key={item.chunk_id} style={s.socialRow}>
          <Text style={s.body}>Potongan {index + 1} · sumber {item.source_id} · v{item.source_version}</Text>
          <Text style={s.muted}>{item.retrieval_method} · skor {Number.isFinite(item.score) ? item.score.toFixed(3) : "—"} · sensitivitas {item.sensitivity}</Text>
          <Text style={s.body}>{item.content}</Text>
          <Text style={s.muted}>Chunk: {item.chunk_id}</Text><Text style={s.muted}>SHA-256: {item.content_sha256}</Text><Text style={s.muted}>Lokasi sumber: {JSON.stringify(item.source_location)}</Text>
          {(item.provider_id || item.model_id || item.model_version || item.index_generation) && <Text style={s.muted}>Indeks: {[item.provider_id, item.model_id, item.model_version, item.index_generation].filter(Boolean).join(" · ")}</Text>}
        </View>)}
      </View><Text style={s.kicker}>SKILLS ({studioSkills.length})</Text>{studioSkills.map(skill => <View key={skill.id} style={s.socialRow}><Text style={s.body}>{skill.name} · {skill.slug} · v{skill.version}</Text><Text style={s.muted}>{skill.status} · scopes: {skill.required_permission_scopes?.join(", ") || "belum ditentukan"}</Text></View>)}<TextInput accessibilityLabel="Capability key" value={studioCapabilityKey} onChangeText={setStudioCapabilityKey} autoCapitalize="none" style={field} placeholder="calendar.read" placeholderTextColor="#8B94AC"/><TextInput accessibilityLabel="Deskripsi capability" value={studioCapabilityDescription} onChangeText={setStudioCapabilityDescription} style={field} placeholder="Tujuan capability" placeholderTextColor="#8B94AC"/><Button title={busy ? "Menyimpan…" : "Ajukan capability"} secondary disabled={busy || studioCapabilityKey.trim().length < 3} onPress={() => void requestStudioCapability()}/><Text style={s.kicker}>INSTALL SKILL & LICENSE</Text><Text style={s.muted}>Pilih Skill dari Agent publik. Persetujuan lisensi mengikat snapshot versi sumber; Skill yang terpasang menjadi draft dan wajib ditinjau sebelum dipublikasikan.</Text>{publicSkillPublications.map(item=><Pressable key={item.id+"-"+item.version} accessibilityRole="radio" accessibilityState={{selected:selectedSkillPublicationId===item.id}} onPress={()=>{setSelectedSkillPublicationId(item.id);setAcceptSkillLicense(false);}} style={[s.socialRow,{borderWidth:1,borderColor:selectedSkillPublicationId===item.id?"#818CF8":"#334155"}]}><Text style={s.body}>{item.name} · v{item.version}</Text><Text style={s.muted}>{item.category} · Source Agent {item.agent_id}</Text><Text style={s.muted}>{JSON.stringify(item.publication_terms)}</Text></Pressable>)}{selectedSkillPublicationId && <View style={s.socialRow}><Pressable accessibilityRole="checkbox" accessibilityState={{checked:acceptSkillLicense}} onPress={()=>setAcceptSkillLicense(value=>!value)} style={{flexDirection:"row",gap:8,alignItems:"center"}}><Text style={s.body}>{acceptSkillLicense?"☑":"□"} Saya menyetujui terms dan lisensi versi Skill ini.</Text></Pressable><Button title={skillInstallBusy?"Memasang…":"Terima lisensi & install draft"} disabled={skillInstallBusy||!acceptSkillLicense||!publicSkillPublications.some(item=>item.id===selectedSkillPublicationId)} onPress={()=>{const item=publicSkillPublications.find(item=>item.id===selectedSkillPublicationId);if(item)void installPublicAgentSkill(item);}}/></View>}<Text style={s.kicker}>INSTALASI AKTIF & RIWAYAT LISENSI ({skillInstallations.length})</Text>{skillInstallations.map(item=><View key={item.id} style={s.socialRow}><Text style={s.body}>Source Skill {item.source_skill_id} · v{item.source_version} · {item.status}</Text><Text style={s.muted}>Installed Skill: {item.installed_skill_id} · License {item.license_terms_digest.slice(0,16)}…</Text>{item.license_expires_at&&<Text style={s.muted}>Berlaku sampai {new Date(item.license_expires_at).toLocaleDateString("id-ID")}</Text>}{item.status==="active"&&<><TextInput accessibilityLabel="Alasan pencabutan lisensi" value={skillInstallRevokeReason} onChangeText={setSkillInstallRevokeReason} style={field} placeholder="Alasan pencabutan lisensi (min. 8 karakter)" placeholderTextColor="#8B94AC"/><Button title="Cabut lisensi" secondary disabled={skillInstallBusy||skillInstallRevokeReason.trim().length<8} onPress={()=>void revokePublicAgentSkillInstallation(item)}/></>}</View>)}<Text style={s.kicker}>CAPABILITIES ({studioCapabilities.length})</Text>{studioCapabilities.map(cap => <View key={cap.id} style={s.socialRow}><Text style={s.body}>{cap.capability_key} · {cap.status}</Text><Text style={s.muted}>Risiko: {cap.risk_level} · bukan izin runtime</Text></View>)}<Button title="Tutup Agent Studio" secondary onPress={() => { retrievalRequestSequence.current += 1; setStudioAgentId(null); setRetrievalQuery(""); setRetrievalResults([]); setRetrievalTraceId(""); setRetrievalError(""); }}/></View>}
        </>}
      </> : tab === "agentSocial" ? <AgentSocialControls session={session} apiBase={apiBase}/> : tab === "challenges" ? <>
        <Text style={s.kicker}>ENG-P12 · SKILL CHALLENGE</Text><Text style={s.title}>Evaluasi versi Skill</Text>
        <Text style={s.muted}>Challenge memakai snapshot Agent/Skill dan rubrik yang dipatok server. Jawaban dinilai oleh evaluator deterministik; tidak ada skor atau reward yang dapat ditentukan oleh klien. Skill dieksekusi server-side melalui Agent Runtime dan Model Router. Challenge tidak dapat diterbitkan atau dieksekusi jika route/policy belum dikonfigurasi.</Text>
        <Text style={s.muted}>Agent</Text>
        {agents.map(agent => <Button key={agent.id} title={(challengeAgentId === agent.id ? "✓ " : "") + agent.display_name + " · " + agent.handle} secondary={challengeAgentId !== agent.id} onPress={() => void loadChallengeCatalog(agent.id)}/>)}
        <Text style={s.muted}>Skill</Text>
        {challengeSkills.map(skill => <Button key={skill.id} title={(challengeSkillId === skill.id ? "✓ " : "") + skill.name + " · v" + skill.version + " · " + skill.status} secondary={challengeSkillId !== skill.id} onPress={() => { setChallengeSkillId(skill.id); setChallengeTestKey(""); setChallengeRun(null); setChallengeNonce(""); }}/>)}
        <Text style={s.muted}>Test case</Text>
        {(challengeSkills.find(skill => skill.id === challengeSkillId)?.tests ?? []).filter(item => typeof item.key === "string").map(item => <Button key={String(item.key)} title={(challengeTestKey === item.key ? "✓ " : "") + String(item.key)} secondary={challengeTestKey !== item.key} onPress={() => setChallengeTestKey(String(item.key))}/>)}
        {challengeSkills.find(skill => skill.id === challengeSkillId)?.hidden_challenges_available && <Button title={challengeTestKey === "__hidden__" ? "✓ Tantangan tersembunyi acak" : "Tantangan tersembunyi acak"} secondary={challengeTestKey !== "__hidden__"} onPress={() => setChallengeTestKey("__hidden__")}/>} 
        {challengeSkillId && !(challengeSkills.find(skill => skill.id === challengeSkillId)?.evaluation_rubric_available) && <Text style={s.warning}>Rubrik evaluasi belum tersedia pada Skill ini.</Text>}
        <Button title={challengeBusy ? "Memproses…" : "Terbitkan challenge"} disabled={challengeBusy || !challengeAgentId || !challengeSkillId || !challengeTestKey} onPress={() => void issueNativeChallenge()}/>
        {challengeRun && <View style={s.socialRow}><Text style={s.kicker}>RUN {challengeRun.id}</Text><Text style={s.body}>Status: {challengeRun.status} · Agent v{challengeRun.agent_version} · Skill v{challengeRun.skill_version}</Text><Text style={s.muted}>Input challenge: {JSON.stringify(challengeRun.challenge_input)}</Text><Text style={s.muted}>Output dibuat server-side dari snapshot Skill; aplikasi tidak mengirim skor atau output kandidat.</Text><Button title="Jalankan Skill & evaluasi" disabled={challengeBusy || !challengeNonce} onPress={() => void submitNativeChallenge()}/>{challengeRun.evaluation_result && <Text style={s.muted}>Hasil: {JSON.stringify(challengeRun.evaluation_result)}{ "\n" }Evidence SHA-256: {challengeRun.evidence_digest || "belum tersedia"}{ "\n" }Runtime evidence: {challengeRun.runtime_evidence_digest || "belum tersedia"}</Text>}<Button title="Bandingkan versi sebelumnya" secondary disabled={challengeBusy || !challengeRun.runtime_evidence_digest} onPress={() => void compareNativeChallenge()}/>{challengeComparison && <Text style={s.muted}>{JSON.stringify(challengeComparison)}</Text>}<TextInput accessibilityLabel="Alasan keputusan pemilik" value={challengeReleaseReason} onChangeText={setChallengeReleaseReason} style={s.input} placeholder="Alasan release atau hold (min. 8 karakter)" placeholderTextColor="#8B94AC"/><Button title="Catat keputusan release" disabled={challengeBusy || challengeRun.status !== "passed" || !challengeComparison || challengeReleaseReason.trim().length < 8 || !!challengeRun.release_decision} onPress={() => void decideNativeChallenge("release")}/><Button title="Catat keputusan hold" secondary disabled={challengeBusy || !challengeRun.runtime_evidence_digest || challengeReleaseReason.trim().length < 8 || !!challengeRun.release_decision} onPress={() => void decideNativeChallenge("hold")}/>{challengeRun.release_decision && <Text style={s.muted}>Keputusan pemilik: {challengeRun.release_decision} — {challengeRun.release_decision_reason}</Text>}</View>}
        <Text style={s.kicker}>RIWAYAT ({challengeRuns.length})</Text>
        {challengeRuns.map(run => <View key={run.id} style={s.socialRow}><Text style={s.body}>{run.challenge_key} · {run.status}</Text><Text style={s.muted}>Agent v{run.agent_version} · Skill v{run.skill_version} · {new Date(run.created_at).toLocaleString()}</Text></View>)}
        <Text style={s.muted}>Achievement hanya berupa bukti non-moneter. Reward finansial/AI Credits tidak diterbitkan sebelum kebijakan resmi dan ledger kanonis mengizinkan.</Text>
      </> : tab === "feed" ? <>
        {selectedFeedContentId && <View style={s.socialRow}>
          <Text style={s.kicker}>KONTEN TERPILIH</Text>
          {selectedFeedLoading ? <Text style={s.muted}>Memuat konten…</Text> : selectedFeedError ? <Text style={s.muted}>{selectedFeedError}</Text> : selectedFeedItem ? <>
            <Text style={s.body}>{selectedFeedItem.creator?.display_name || selectedFeedItem.creator?.username || "Kreator"}</Text>
            {!!selectedFeedItem.body && <Text style={s.body}>{selectedFeedItem.body}</Text>}
            {(selectedFeedItem.media || []).map(media => media.preview_url ? <Button key={media.id} title={"Buka " + media.filename} secondary onPress={() => void Linking.openURL(media.preview_url!)} /> : null)}
          </> : <Text style={s.muted}>Konten tidak tersedia atau tidak dapat diakses.</Text>}
          <Button title="Tutup konten" secondary onPress={() => { setSelectedFeedContentId(null); setSelectedFeedItem(null); setSelectedFeedError(""); }} />
        </View>}
        <Text style={s.kicker}>ENG-P14 · SOCIAL FEED</Text><Text style={s.title}>Feed sosial</Text>
        <Text style={s.muted}>Konten publik yang telah disetujui. Ranking menghormati relasi follow, block, mute, dan preferensi Anda.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button title={feedMode === "for_you" ? "✓ Untuk Anda" : "Untuk Anda"} secondary={feedMode !== "for_you"} disabled={feedBusy} onPress={() => void selectNativeFeedMode("for_you")}/>
          <Button title={feedMode === "following" ? "✓ Mengikuti" : "Mengikuti"} secondary={feedMode !== "following"} disabled={feedBusy} onPress={() => void selectNativeFeedMode("following")}/>
          <Button title={feedMode === "recent" ? "✓ Terbaru" : "Terbaru"} secondary={feedMode !== "recent"} disabled={feedBusy} onPress={() => void selectNativeFeedMode("recent")}/>
          <Button title={feedPersonalization ? "Personalisasi: aktif" : "Personalisasi: mati"} secondary={!feedPersonalization} disabled={feedBusy} onPress={() => void toggleNativeFeedPersonalization(!feedPersonalization)}/>
          <Button title="Muat ulang" secondary disabled={feedBusy} onPress={() => void loadNativeFeed(true)}/>
        </View>
        {feedBusy && <View accessibilityRole="progressbar" style={{ paddingVertical: 10, alignItems: "center" }}><ActivityIndicator color="#A5B4FC"/><Text style={s.muted}>Memuat feed…</Text></View>}
        {!feedBusy && feedItems.length === 0 && <Text style={s.muted}>Belum ada konten publik yang disetujui.</Text>}
        {feedItems.map(item => <View key={item.id} style={s.socialRow}>
          <Text style={s.muted}>Creator {item.owner_id.slice(0, 8)} · {new Date(item.published_at || item.created_at).toLocaleString()}</Text>
          {!!item.body && <Text style={s.body}>{item.body}</Text>}
          {item.media?.map(media => media.preview_url ? <Button key={media.id} title={"Buka " + media.filename} secondary onPress={() => { void recordNativeFeedSignal(item.id, "view", Math.max(0, feedItems.findIndex(row => row.id === item.id))); void Linking.openURL(media.preview_url!); }}/> : null)}
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button title={(item.viewer_reaction ? "♥ Disukai" : "♡ Suka") + " · " + (item.engagement?.likes ?? 0)} secondary={!!item.viewer_reaction} disabled={feedBusy} onPress={() => void nativeFeedAction(item, "like")}/>
            <Button title={(item.saved ? "Tersimpan" : "Simpan") + " · " + (item.engagement?.saves ?? 0)} secondary={!!item.saved} disabled={feedBusy} onPress={() => void nativeFeedAction(item, "save")}/>
            <Button title={"Bagikan · " + (item.engagement?.shares ?? 0)} secondary disabled={feedBusy} onPress={() => void shareNativeContent(item)}/>
            <Button title="Repost" secondary disabled={feedBusy} onPress={() => void createNativeRepost(item, "repost")}/>
            <Button title="Kutip" secondary disabled={feedBusy} onPress={() => { setFeedQuoteTarget(item); setFeedQuoteDraft(""); }}/>
            <Button title="Tidak tertarik" secondary disabled={feedBusy} onPress={() => void submitNativeFeedFeedback(item, "not_interested")}/>
            <Button title="Sembunyikan kreator" secondary disabled={feedBusy} onPress={() => void submitNativeFeedFeedback(item, "hide_creator")}/>
            <Button title="Laporkan" secondary disabled={feedBusy} onPress={() => chooseNativeReportReason(item)}/>
            <Button title={feedCommentsOpen[item.id] ? "Tutup komentar" : "Lihat komentar"} secondary disabled={feedBusy} onPress={() => void toggleNativeComments(item)}/>
          </View>
          {feedCommentsOpen[item.id] && (feedComments[item.id] ?? []).filter(comment => !comment.parent_comment_id).map(comment => <View key={comment.id} style={s.socialRow}>
            <Text style={s.muted}>{comment.actor_user_id.slice(0, 8)} · {new Date(comment.created_at).toLocaleString()}</Text>
            <Text style={s.body}>{comment.body}</Text>
            <Button title="Balas" secondary disabled={feedBusy} onPress={() => setFeedReplyTargets(current => ({ ...current, [item.id]: comment.id }))}/>
            {(feedComments[item.id] ?? []).filter(reply => reply.parent_comment_id === comment.id).map(reply => <View key={reply.id} style={[s.socialRow, { marginLeft: 16, borderColor: "#6366F1" }]}><Text style={s.muted}>{reply.actor_user_id.slice(0, 8)} · {new Date(reply.created_at).toLocaleString()}</Text><Text style={s.body}>{reply.body}</Text></View>)}
          </View>)}
          <TextInput accessibilityLabel="Tulis komentar feed" value={feedCommentDrafts[item.id] || ""} onChangeText={value => setFeedCommentDrafts(current => ({ ...current, [item.id]: value }))} maxLength={2000} style={field} placeholder={feedReplyTargets[item.id] ? "Tulis balasan…" : "Tulis komentar…"} placeholderTextColor="#8B94AC"/>
          <Button title={feedReplyTargets[item.id] ? "Kirim balasan" : "Kirim komentar"} disabled={feedBusy || !(feedCommentDrafts[item.id] || "").trim()} onPress={() => void submitNativeFeedComment(item, feedReplyTargets[item.id])}/>
          {feedQuoteTarget?.id === item.id && <View style={s.socialRow}><Text style={s.body}>Kutip postingan ini dengan atribusi ke kreator asli.</Text><TextInput accessibilityLabel="Teks kutipan" multiline value={feedQuoteDraft} onChangeText={setFeedQuoteDraft} maxLength={2000} style={field} placeholder="Tambahkan pemikiran Anda…" placeholderTextColor="#8B94AC"/><View style={{ flexDirection: "row", gap: 8 }}><Button title="Batal" secondary onPress={() => { setFeedQuoteTarget(null); setFeedQuoteDraft(""); }}/><Button title="Terbitkan kutipan" disabled={feedBusy || !feedQuoteDraft.trim()} onPress={() => void createNativeRepost(item, "quote", feedQuoteDraft.trim())}/></View></View>}
          <Text style={s.muted}>{item.engagement?.comments ?? 0} komentar · sinyal ranking: terbaru, follow, engagement</Text>
        </View>)}
        {feedCursor && <Button title="Muat feed berikutnya" secondary disabled={feedBusy} onPress={() => void loadNativeFeed(false)}/>}
      </> : tab === "reels" ? <>
        <Text style={s.kicker}>ENG-P15 · REELS</Text><Text style={s.title}>Video pendek & audio</Text>
        <Text style={s.muted}>Konten yang lolos moderasi diambil dari API Reels kanonis. Pemutaran memakai URL signed berjangka pendek; tombol putar membuka pemutar media perangkat.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button title="Muat ulang" secondary disabled={reelsBusy} onPress={() => void loadNativeReels(true)}/>
        </View>
        {reelsBusy && <View accessibilityRole="progressbar" style={{ paddingVertical: 10, alignItems: "center" }}><ActivityIndicator color="#A5B4FC"/><Text style={s.muted}>Memuat Reels…</Text></View>}
        {!reelsBusy && reelsItems.length === 0 && <Text style={s.muted}>Belum ada video/audio publik yang disetujui.</Text>}
        {reelsItems.map(item => <View key={item.id} style={[s.socialRow, { gap: 10 }]}>
          <Text style={s.muted}>Creator {item.owner_id.slice(0, 8)} · {new Date(item.published_at || item.created_at).toLocaleString()}</Text>
          {!!item.body && <Text style={s.body}>{item.body}</Text>}
          {item.media?.map(media => media.preview_url ? <View key={media.id} style={s.socialRow}>
            <Text style={s.body}>{media.media_type.startsWith("audio/") ? "♫ Audio" : "▶ Video"} · {media.filename}</Text>
            <Button title={media.media_type.startsWith("audio/") ? "Putar audio" : "Putar video"} onPress={() => void Linking.openURL(media.preview_url!)} />
          </View> : null)}
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button title={(item.viewer_reaction ? "♥ Disukai" : "♡ Suka") + " · " + (item.engagement?.likes ?? 0)} secondary={!!item.viewer_reaction} disabled={reelsBusy} onPress={() => void nativeFeedAction(item, "like")}/>
            <Button title={"Bagikan · " + (item.engagement?.shares ?? 0)} secondary disabled={reelsBusy} onPress={() => void shareNativeContent(item)}/>
          </View>
        </View>)}
        {reelsCursor && <Button title="Muat Reels berikutnya" secondary disabled={reelsBusy} onPress={() => void loadNativeReels(false)}/>}
      </> : tab === "content" ? <>
        <Text style={s.kicker}>ENG-P13 · CREATOR STUDIO</Text><Text style={s.title}>Buat konten</Text>
        <Text style={s.muted}>Draft teks atau media disimpan melalui API. Konten publik baru tayang setelah moderasi.</Text>
        <TextInput accessibilityLabel="Isi konten" value={contentBody} onChangeText={setContentBody} multiline maxLength={10000} style={[s.input, { minHeight: 110, textAlignVertical: "top", paddingTop: 12 }]} placeholder="Apa yang ingin kamu bagikan?" placeholderTextColor="#8B94AC"/>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title={contentVisibility === "public" ? "✓ Publik" : "Publik"} secondary={contentVisibility !== "public"} onPress={() => setContentVisibility("public")}/><Button title={contentVisibility === "followers" ? "✓ Pengikut" : "Pengikut"} secondary={contentVisibility !== "followers"} onPress={() => setContentVisibility("followers")}/><Button title={contentVisibility === "private" ? "✓ Pribadi" : "Pribadi"} secondary={contentVisibility !== "private"} onPress={() => setContentVisibility("private")}/></View>
        <Button title={contentFile ? "Media: " + contentFile.name : "Pilih gambar/video/audio"} secondary onPress={() => void chooseContentMedia()}/>
        {contentFile && <Text style={s.muted}>{contentFile.mimeType} · {contentFile.size ? (contentFile.size / 1048576).toFixed(2) + " MB" : "ukuran tidak diketahui"}</Text>}
        {contentUploadProgress > 0 && <Text style={s.muted}>Unggah resumable: {contentUploadProgress}%</Text>}
        <Button title={contentBusy ? "Memproses…" : "Simpan draft"} disabled={contentBusy || (!contentBody.trim() && !contentFile)} onPress={() => void createNativeContentDraft()}/>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Text style={s.kicker}>KONTEN SAYA ({contentItems.length})</Text><View style={{flexDirection:"row",gap:8}}><Button title="Muat ulang" secondary disabled={contentBusy} onPress={() => void loadMyContent()}/><Button title="Tampilkan dihapus" secondary disabled={contentBusy} onPress={() => void loadMyContent(true)}/></View></View>
        {contentItems.length === 0 ? <Text style={s.muted}>Belum ada konten.</Text> : contentItems.map(item => <View key={item.id} style={s.socialRow}><Text style={s.body}>{item.body || item.media?.map(media => media.filename).join(", ") || "Konten media"}</Text><Text style={s.muted}>{item.content_type} · v{item.version} · {item.status}/{item.moderation_status}</Text><View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title="Pratinjau" secondary disabled={contentBusy} onPress={() => void previewNativeContent(item)}/>{["draft","failed"].includes(item.status) && <Button title="Edit draft" secondary disabled={contentBusy} onPress={() => { setContentDraftId(item.id); setContentBody(item.body || ""); setContentVisibility(item.visibility as "public" | "followers" | "private"); setContentFile(null); setContentUploadId(""); }}/>}{item.status === "failed" && <Button title="Pulihkan draft" secondary disabled={contentBusy} onPress={() => void retryNativeContent(item)}/>}{["draft","failed"].includes(item.status) && <Button title="Kirim review" disabled={contentBusy} onPress={() => void submitNativeContent(item)}/>}{["draft","failed","published"].includes(item.status) && <Button title="Arsipkan" secondary disabled={contentBusy} onPress={() => confirmArchiveNativeContent(item)}/>}{["draft","failed","archived"].includes(item.status) && <Button title="Hapus" secondary disabled={contentBusy} onPress={() => confirmDeleteNativeContent(item)}/>}{item.status === "deleted" && <Button title="Pulihkan (30 hari)" secondary disabled={contentBusy} onPress={() => void restoreNativeContent(item)}/>}</View></View>)}
        <ContentAppealsPanel accessToken={session.access_token} contentItems={contentItems}/>
      </> : socialLoading ? <View accessibilityRole="progressbar" style={{ paddingVertical: 18, alignItems: "center", gap: 8 }}><ActivityIndicator color="#A5B4FC"/><Text style={s.muted}>Memuat Social Graph…</Text></View> : socialGraph ? <>
        <Text style={s.kicker}>SOCIAL GRAPH</Text><Text style={s.title}>Relasi dan minat</Text>
        <Text style={s.muted}>Relasi dan preferensi minat disimpan melalui API kanonis. Pencarian username menghormati pengaturan penemuan akun; profil privat hanya menampilkan identitas minimal.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button title="Target Human" secondary={socialTargetType !== "human"} onPress={() => { setSocialTargetType("human"); setSocialDiscoveryUsers([]); setSocialDiscoveryError(""); }}/>
          <Button title="Target AI Agent" secondary={socialTargetType !== "agent"} onPress={() => { setSocialTargetType("agent"); setSocialDiscoveryUsers([]); setSocialDiscoveryError(""); }}/>
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button title="Bertindak sebagai Human" secondary={Boolean(socialActorAgentId)} onPress={() => setSocialActorAgentId("")}/>
          {socialActorAgents.filter(agent => agent.status === "active").map(agent => <Button key={agent.id} title={"Sebagai @" + agent.handle + " · " + agent.ownership_role} secondary={socialActorAgentId !== agent.id} onPress={() => setSocialActorAgentId(agent.id)}/>)}
        </View>
        {socialActorAgentId ? <Text style={s.muted}>Interaksi menggunakan identitas Agent terpilih dan tetap diaudit atas pemilik akun.</Text> : <Text style={s.muted}>Interaksi menggunakan identitas Human Anda.</Text>}
        <TextInput accessibilityLabel={socialTargetType === "agent" ? "Cari handle Agent" : "Cari username"} value={socialDiscoveryQuery} onChangeText={setSocialDiscoveryQuery} autoCapitalize="none" maxLength={40} style={field} placeholder={socialTargetType === "agent" ? "@handle-agent" : "@username"} placeholderTextColor="#8B94AC"/>
        <Button title={socialDiscoveryBusy ? "Mencari…" : socialTargetType === "agent" ? "Cari Agent publik" : "Cari username"} disabled={socialDiscoveryBusy || socialDiscoveryQuery.trim().length < 3} onPress={() => void searchSocialUsers()}/>
        {!!socialDiscoveryError && <Text accessibilityRole="alert" style={s.error}>{socialDiscoveryError}</Text>}
        {socialDiscoveryUsers.map(discovered => <View key={discovered.id} style={s.socialRow}><View style={{ flex: 1 }}><Text style={s.body}>{discovered.display_name} · @{discovered.username}{socialTargetType === "agent" ? " · AI Agent" : ""}</Text><Text style={s.muted}>{discovered.visibility === "private" ? "Profil privat · detail disembunyikan" : discovered.bio || "Profil publik"}</Text></View><Button title="Ikuti" disabled={busy || socialDiscoveryBusy} onPress={() => void addSocialEdge("follow", discovered.id, socialTargetType)}/></View>)}
        {!socialDiscoveryBusy && !socialDiscoveryError && socialDiscoveryQuery.trim().length >= 3 && socialDiscoveryUsers.length === 0 && <Text style={s.muted}>Tidak ada akun yang dapat ditemukan untuk username tersebut.</Text>}
        <Text style={s.kicker}>REKOMENDASI KONEKSI</Text>
        {!!socialRecommendationsError && <Text accessibilityRole="alert" style={s.error}>Rekomendasi tidak tersedia: {socialRecommendationsError}</Text>}
        {socialRecommendations.map(item => <View key={item.id} style={s.socialRow}><View style={{ flex: 1 }}><Text style={s.body}>{item.display_name || item.username || "Pengguna"}</Text><Text style={s.muted}>{item.username ? "@" + item.username + " · " : ""}{item.mutual_followers_count} koneksi bersama · {item.shared_interests_count} kecocokan minat</Text></View><Button title="Ikuti" disabled={busy} onPress={() => void followSocialRecommendation(item, "human")}/></View>)}
        {!socialRecommendationsError && socialRecommendations.length === 0 && <Text style={s.muted}>Belum ada rekomendasi koneksi publik yang memenuhi pengaturan privasi.</Text>}
        <Text style={s.kicker}>REKOMENDASI AI AGENT</Text>
        {!!socialAgentRecommendationsError && <Text accessibilityRole="alert" style={s.error}>Rekomendasi AI Agent tidak tersedia: {socialAgentRecommendationsError}</Text>}
        {socialAgentRecommendations.map(item => <View key={item.id} style={s.socialRow}><View style={{ flex: 1 }}><Text style={s.body}>{item.display_name || item.handle}</Text><Text style={s.muted}>@{item.handle} · {item.mutual_followers_count} koneksi pemilik · {item.shared_interests_count} kecocokan minat</Text></View><Button title="Ikuti Agent" disabled={busy} onPress={() => void followSocialRecommendation(item, "agent")}/></View>)}
        {!socialAgentRecommendationsError && socialAgentRecommendations.length === 0 && <Text style={s.muted}>Belum ada AI Agent publik yang memenuhi pengaturan privasi.</Text>}
        <Text style={s.kicker}>TARGET MANUAL · {socialTargetType === "agent" ? "AI AGENT" : "HUMAN"}</Text>
        <TextInput accessibilityLabel="ID node target untuk relasi" value={targetUserId} onChangeText={setTargetUserId} autoCapitalize="none" style={field} placeholder={socialTargetType === "agent" ? "UUID AI Agent aktif dan publik" : "UUID akun Human"} placeholderTextColor="#8B94AC"/>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title="Blokir" secondary disabled={busy || !targetUserId.trim() || Boolean(socialActorAgentId && socialActorAgents.find(agent => agent.id === socialActorAgentId)?.ownership_role !== "owner")} onPress={() => void addSocialEdge("block")}/><Button title="Bisukan" secondary disabled={busy || !targetUserId.trim()} onPress={() => void addSocialEdge("mute")}/></View>
        {socialActorAgentId && socialActorAgents.find(agent => agent.id === socialActorAgentId)?.ownership_role === "operator" && <Text style={s.muted}>Operator Agent dapat follow dan mute; tindakan block hanya dapat dilakukan pemilik Agent.</Text>}
        <Text style={s.kicker}>PERMINTAAN MASUK ({socialGraph.incoming_requests.length})</Text>
        {socialGraph.incoming_requests.length ? socialGraph.incoming_requests.map(edge => <View key={edge.id} style={s.socialRow}><Text style={s.body}>{edge.actor_node_type === "agent" ? "AI Agent · " + edge.actor_agent_id : "Human · " + edge.actor_user_id}</Text><View style={{ flexDirection: "row", gap: 8 }}><Button title="Terima" disabled={busy} onPress={() => void resolveFollowRequest(edge.id, true)}/><Button title="Tolak" secondary disabled={busy} onPress={() => void resolveFollowRequest(edge.id, false)}/></View></View>) : <Text style={s.muted}>Belum ada permintaan masuk.</Text>}
        <Text style={s.kicker}>RELASI ({socialGraph.outgoing.length})</Text>
        {socialGraph.outgoing.map(edge => <View key={edge.id} style={s.socialRow}><Text style={s.body}>{edge.actor_node_type === "agent" ? "Agent " + edge.actor_agent_id : "Human"} → {edge.target_node_type === "agent" ? "Agent " + edge.target_agent_id : "Human " + edge.target_user_id} · {edge.edge_type} · {edge.status || "active"}</Text><Button title="Hapus" secondary disabled={busy} onPress={() => void removeSocialEdge(edge)}/></View>)}
        <Text style={s.kicker}>PENGIKUT ANDA ({socialGraph.summary?.followers ?? socialGraph.incoming_followers?.length ?? 0})</Text>
        {(socialGraph.incoming_followers || []).length ? socialGraph.incoming_followers!.map(edge => <View key={edge.id} style={s.socialRow}><Text style={s.body}>{edge.actor_user_id}</Text><Text style={s.muted}>mengikuti Anda</Text></View>) : <Text style={s.muted}>Belum ada pengikut yang dapat ditampilkan.</Text>}
        {socialGraph.summary && <Text style={s.muted}>Mengikuti {socialGraph.summary.following} · Pengikut {socialGraph.summary.followers} · Permintaan {socialGraph.summary.pending_follow_requests} · Blokir {socialGraph.summary.blocked} · Bisukan {socialGraph.summary.muted}{socialGraph.summary.truncated ? " · Daftar dibatasi 500" : ""}</Text>}
        <Text style={s.kicker}>ACTIVITY STREAM ({socialActivity.length})</Text>
        {socialActivity.length ? socialActivity.slice(0, 12).map(item => <View key={item.id} style={s.socialRow}>
          <View style={{ flex: 1 }}>
            <Text style={s.body}>{item.event_type.replaceAll(".", " · ")}</Text>
            <Text style={s.muted}>{item.actor_node_type === "agent" ? "AI Agent " + (item.actor_agent_id || "") : "Human"}{item.target_node_type ? " → " + (item.target_node_type === "agent" ? "AI Agent " + (item.target_agent_id || "") : "Human") : ""}</Text>
          </View>
          <Text style={s.muted}>{new Date(item.created_at).toLocaleDateString("id-ID")}</Text>
        </View>) : <Text style={s.muted}>Belum ada aktivitas relasi.</Text>}
        <Text style={s.kicker}>MINAT</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>{interestCatalog.map(item => <Button key={item.interest_key} title={interestKey === item.interest_key ? "✓ " + item.label : item.label + (item.sensitivity === "sensitive" ? " · eksplisit" : "")} secondary={interestKey !== item.interest_key} onPress={() => { setInterestKey(item.interest_key); setPassionInterestKey(item.interest_key); setHabitInterestKey(item.interest_key); }}/>)}</View>
        <Text style={s.muted}>{interestCatalog.length ? "Pilih minat dari taksonomi resmi Allpha." : "Taksonomi minat belum tersedia dari API."}</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}><Button title={interestPreference === "interested" ? "✓ Diminati" : "Diminati"} secondary={interestPreference !== "interested"} onPress={() => setInterestPreference("interested")}/><Button title={interestPreference === "not_interested" ? "✓ Tidak diminati" : "Tidak diminati"} secondary={interestPreference !== "not_interested"} onPress={() => setInterestPreference("not_interested")}/></View>
        <Button title="Simpan minat" disabled={busy || !interestKey.trim()} onPress={() => void saveInterest()}/>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>{socialGraph.interests.map(item => <View key={item.interest_key} style={[s.socialRow,{flexGrow:1}]}><Text style={s.body}>{item.interest_key} · {item.preference === "interested" ? "Diminati" : "Tidak diminati"}</Text><View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}><Button title={item.preference === "interested" ? "Tandai tidak diminati" : "Aktifkan minat"} secondary disabled={busy} onPress={() => void updateInterestPreference(item.interest_key,item.preference === "interested" ? "not_interested" : "interested")}/><Button title="Hapus" secondary disabled={busy} onPress={() => void removeInterest(item.interest_key)}/></View></View>)}</View>
        <Text style={s.kicker}>PASSION GRAPH · PILIHAN EKSPLISIT</Text>
        <Text style={s.muted}>Minat mendalam hanya disimpan dari pilihan Anda; bukan hasil inferensi sensitif.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>{interestCatalog.map(item => <Button key={"passion:" + item.interest_key} title={passionInterestKey === item.interest_key ? "✓ " + item.label : item.label + (item.sensitivity === "sensitive" ? " · eksplisit" : "")} secondary={passionInterestKey !== item.interest_key} onPress={() => setPassionInterestKey(item.interest_key)}/>)}</View>
        <TextInput accessibilityLabel="Tambah Passion Graph" value={passionInterestKey} onChangeText={value => setPassionInterestKey(value.toLowerCase())} autoCapitalize="none" maxLength={80} style={field} placeholder="kunci minat kanonis" placeholderTextColor="#8B94AC"/>
        <Button title="Simpan Passion · Human" disabled={busy || !passionInterestKey.trim()} onPress={() => void saveInterestGraphSignal("passion", passionInterestKey)}/>{socialActorAgents.filter(agent => agent.status === "active" && agent.ownership_role === "owner").map(agent => <Button key={agent.id} title={"Passion · @" + agent.handle} secondary disabled={busy || !passionInterestKey.trim()} onPress={() => void saveInterestGraphSignal("passion", passionInterestKey, agent.id)}/>)}
        <Text style={s.kicker}>HABIT GRAPH · KONTROL PERSONALISASI</Text>
        <Text style={s.muted}>Tambahkan pola yang Anda pilih sendiri. Sinyal observasi hanya dapat dicatat jika personalisasi aktif dan berizin.</Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>{interestCatalog.map(item => <Button key={"habit:" + item.interest_key} title={habitInterestKey === item.interest_key ? "✓ " + item.label : item.label + (item.sensitivity === "sensitive" ? " · eksplisit" : "")} secondary={habitInterestKey !== item.interest_key} onPress={() => setHabitInterestKey(item.interest_key)}/>)}</View>
        <TextInput accessibilityLabel="Tambah Habit Graph" value={habitInterestKey} onChangeText={value => setHabitInterestKey(value.toLowerCase())} autoCapitalize="none" maxLength={80} style={field} placeholder="kunci minat kanonis" placeholderTextColor="#8B94AC"/>
        <Button title="Simpan Habit · Human" disabled={busy || !habitInterestKey.trim()} onPress={() => void saveInterestGraphSignal("habit", habitInterestKey)}/>{socialActorAgents.filter(agent => agent.status === "active" && agent.ownership_role === "owner").map(agent => <Button key={agent.id} title={"Habit · @" + agent.handle} secondary disabled={busy || !habitInterestKey.trim()} onPress={() => void saveInterestGraphSignal("habit", habitInterestKey, agent.id)}/>)}
        {interestGraphSignals.map(signal => <View key={(signal.agent_id || "human") + ":" + signal.signal_type + ":" + signal.interest_key} style={s.socialRow}>
          <View style={{flex:1}}><Text style={s.body}>{signal.signal_type === "passion" ? "Passion" : "Habit"} · {signal.interest_key} · {signal.agent_id ? "AI Agent " + (socialActorAgents.find(agent => agent.id === signal.agent_id)?.handle || signal.agent_id) : "Human"}</Text><Text style={s.muted}>Sumber: {signal.signal_source} · Strength {signal.strength}</Text></View>
          <Button title="Hapus" secondary disabled={busy} onPress={() => void removeInterestGraphSignal(signal)}/>
        </View>)}
        {socialGraph.blocked_by.length > 0 && <Text style={s.muted}>Akun yang memblokir Anda: {socialGraph.blocked_by.map(edge => edge.actor_user_id).join(", ")}</Text>}
      </> : <><Text style={s.muted}>Data Social Graph belum dimuat.</Text><Button title="Muat ulang" onPress={() => void loadSocialGraph()}/></>}
      {!!error && !loading && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!message && <Text accessibilityRole="alert" style={s.success}>{message}</Text>}
      <View style={[s.card, { padding: 14, borderRadius: 18 }]}>
        <Text style={s.kicker}>ENG-P22 · SPATIAL RENDERER</Text>
        <Text style={s.title}>Pratinjau World Scene</Text>
        <Text style={s.muted}>Masukkan scene key yang telah dipublikasikan. Aplikasi hanya meminta manifest publik dari API; tidak ada aset contoh atau akses database langsung.</Text>
        <TextInput accessibilityLabel="Scene key publik" value={spatialSceneKey} onChangeText={setSpatialSceneKey} autoCapitalize="none" maxLength={120} style={field} placeholder="scene-key" placeholderTextColor="#8B94AC"/>
        <Button title="Muat scene dari API" disabled={spatialSceneKey.trim().length < 3} onPress={() => setSpatialActiveKey(spatialSceneKey.trim())}/>
        {spatialActiveKey.length >= 3 && <CanonicalNativeWorldRenderer sceneKey={spatialActiveKey}/>}
      </View>
      <View style={[s.card, { padding: 14, borderRadius: 18 }]}><Text style={s.kicker}>ENG-P21 · UNIVERSE NAVIGATION</Text><SpatialNavigationScreen/></View>
      <View style={[s.card, { padding: 14, borderRadius: 18 }]}><Text style={s.kicker}>ENG-P22 · THEME BUILDER / GLB MANIFEST</Text><SpatialThemeCatalogScreen/></View>
      <Button title="Keluar" secondary onPress={() => void (async () => { try { const token = await getNativeAccessToken(); const response = await fetch(apiBase + "/v1/auth/revoke", { method: "POST", headers: { Authorization: "Bearer " + token, Accept: "application/json" } }); if (!response.ok) throw new Error("Sesi belum berhasil dicabut. Periksa koneksi lalu coba kembali."); await supabase?.auth.signOut({ scope: "local" }); } catch (cause) { Alert.alert("Tidak dapat keluar", cause instanceof Error ? cause.message : "Pencabutan sesi gagal."); } })()}/>
    </View>
    <Text style={s.footnote}>Data identitas, pengaturan dan privasi dibaca/ditulis melalui API resmi. Tidak ada akses database langsung dari aplikasi.</Text>
  </ScrollView>;
}

function Navigator() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [journeyReady, setJourneyReady] = useState(false);
  const [journeyTab, setJourneyTab] = useState<"agents" | "feed">("feed");
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [authCallbackStatus, setAuthCallbackStatus] = useState<"pending" | "success" | "error">("pending");
  const [sessionVerificationError, setSessionVerificationError] = useState<string | null>(null);
  const retrySessionVerificationRef = useRef<(() => void) | null>(null);
  const recoveryFlowRef = useRef(false);
  const processedAuthUrls = useRef(new Set<string>());
  const journeyRequestSequence = useRef(0);

  // Keep Supabase token refresh aligned with the native application lifecycle.
  // Refreshing while backgrounded wastes work; failing to restart on foreground
  // can leave a restored session stale when the user returns to the app.
  useEffect(() => {
    if (!supabase) return;
    const syncAuthRefresh = (state: string | null) => {
      if (state === "active" || state === null) supabase.auth.startAutoRefresh();
      else supabase.auth.stopAutoRefresh();
    };
    syncAuthRefresh(AppState.currentState);
    const subscription = AppState.addEventListener("change", syncAuthRefresh);
    return () => {
      subscription.remove();
      supabase.auth.stopAutoRefresh();
    };
  }, []);

  useEffect(() => {
    let active = true;
    let authEventSeen = false;
    const handleNativeAuthUrl = async (rawUrl: string) => {
      if (!supabase || !rawUrl || processedAuthUrls.current.has(rawUrl)) return;
      let parsed: URL;
      try { parsed = new URL(rawUrl); } catch { return; }
      const callbackPath = (parsed.hostname + parsed.pathname).toLowerCase();
      if (callbackPath !== "auth/callback" && callbackPath !== "auth/recovery") return;
      if (callbackPath === "auth/callback") setAuthCallbackStatus("pending");
      processedAuthUrls.current.add(rawUrl);
      const hash = new URLSearchParams(parsed.hash.replace(/^#/, ""));
      const read = (key: string) => parsed.searchParams.get(key) || hash.get(key);
      const errorCode = read("error") || read("error_code");
      if (errorCode || read("error_description")) {
        if (callbackPath === "auth/callback") setAuthCallbackStatus("error");
        Alert.alert("Tautan autentikasi tidak valid", "Tautan mungkin kedaluwarsa atau sudah digunakan. Minta tautan baru dari aplikasi.");
        return;
      }
      const recovery = callbackPath === "auth/recovery" || read("type") === "recovery";
      if (recovery) { recoveryFlowRef.current = true; setRecoveryMode(true); }
      try {
        const code = parsed.searchParams.get("code");
        if (code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
          if (recovery && data.session) { setSession(data.session); setJourneyReady(true); setReady(true); }
          else if (data.session) setAuthCallbackStatus("success");
          else if (callbackPath === "auth/callback") setAuthCallbackStatus("error");
          return;
        }
        const accessToken = read("access_token");
        const refreshToken = read("refresh_token");
        if (!accessToken || !refreshToken) throw new Error("Token autentikasi tidak lengkap.");
        const { data, error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        if (error) throw error;
        if (recovery && data.session) { setSession(data.session); setJourneyReady(true); setReady(true); }
        else if (data.session) setAuthCallbackStatus("success");
        else if (callbackPath === "auth/callback") setAuthCallbackStatus("error");
      } catch {
        // Release the deduplication lock after a transient exchange/session error.
        // A later Linking event or app relaunch can retry the same callback URL;
        // successfully processed URLs remain locked to prevent duplicate exchanges.
        processedAuthUrls.current.delete(rawUrl);
        recoveryFlowRef.current = false;
        setRecoveryMode(false);
        if (callbackPath === "auth/callback") setAuthCallbackStatus("error");
        Alert.alert("Autentikasi gagal", "Tautan tidak dapat diverifikasi. Periksa koneksi lalu buka kembali tautan atau minta tautan baru.");
      }
    };
    const authLinkSubscription = Linking.addEventListener("url", ({ url }) => { void handleNativeAuthUrl(url); });
    void Linking.getInitialURL().then(url => { if (url) void handleNativeAuthUrl(url); });
    const resolveJourney = async (next: Session | null) => {
      if (!active) return;
      const sequence = ++journeyRequestSequence.current;
      setSession(next);
      setJourneyReady(false);
      setSessionVerificationError(null);
      if (!next) {
        retrySessionVerificationRef.current = null;
        setJourneyTab("feed");
        if (active && sequence === journeyRequestSequence.current) setJourneyReady(true);
        return;
      }
      retrySessionVerificationRef.current = () => {
        setSessionVerificationError(null);
        void resolveJourney(next);
      };
      try {
        // Verify the persisted token against Supabase Auth without relying on
        // client-side cached session state, then bootstrap the same Human
        // identity contract used by Web before loading any domain surface.
        const authResponse = await fetch(supabaseUrl.replace(/\/$/, "") + "/auth/v1/user", {
          headers: { apikey: supabaseKey, Authorization: "Bearer " + next.access_token, Accept: "application/json" },
        });
        if (sequence !== journeyRequestSequence.current) return;
        if (!authResponse.ok) {
          if (authResponse.status === 401 || authResponse.status === 403) {
            await supabase?.auth.signOut({ scope: "local" });
            if (sequence === journeyRequestSequence.current) setSession(null);
            return;
          }
          throw new Error("Layanan verifikasi Supabase sementara tidak tersedia. Sesi lokal tetap disimpan; coba lagi.");
        }
        const verifiedUser = await authResponse.json() as { id?: string; email_confirmed_at?: string | null };
        if (verifiedUser.id !== next.user.id || !verifiedUser.email_confirmed_at) {
          if (sequence !== journeyRequestSequence.current) return;
          await supabase?.auth.signOut({ scope: "local" });
          if (sequence === journeyRequestSequence.current) setSession(null);
          return;
        }
        const meResponse = await fetch(apiBase + "/v1/me", {
          headers: { Authorization: "Bearer " + next.access_token, Accept: "application/json" },
        });
        if (sequence !== journeyRequestSequence.current) return;
        if (!meResponse.ok) {
          if (meResponse.status === 401 || meResponse.status === 403) {
            await supabase?.auth.signOut({ scope: "local" });
            if (sequence === journeyRequestSequence.current) setSession(null);
            return;
          }
          throw new Error("Allpha API sementara tidak dapat memverifikasi identitas. Sesi lokal tetap disimpan; coba lagi.");
        }
        const me = await meResponse.json() as { profile?: Profile };
        if (me.profile?.account_status !== "active") {
          if (sequence !== journeyRequestSequence.current) return;
          await supabase?.auth.signOut({ scope: "local" });
          if (sequence === journeyRequestSequence.current) setSession(null);
          return;
        }
        const response = await fetch(apiBase + "/v1/agents", {
          headers: { Authorization: "Bearer " + next.access_token, Accept: "application/json" },
        });
        if (sequence !== journeyRequestSequence.current) return;
        if (!response.ok) {
          setJourneyTab("agents");
        } else {
          const payload = await response.json() as { items?: AgentIdentity[] };
          if (sequence !== journeyRequestSequence.current) return;
          setJourneyTab(Array.isArray(payload.items) && payload.items.length > 0 ? "feed" : "agents");
        }
      } catch (cause) {
        // Network/5xx failures are recoverable: keep the persisted session but
        // never render protected surfaces until Supabase and FastAPI verify it.
        if (sequence === journeyRequestSequence.current) {
          setJourneyTab("feed");
          setSessionVerificationError(cause instanceof Error ? cause.message : "Verifikasi sesi gagal sementara. Periksa koneksi lalu coba lagi.");
        }
      } finally {
        if (active && sequence === journeyRequestSequence.current) setJourneyReady(true);
      }
    };

    if (!supabase) {
      setReady(true);
      setJourneyReady(true);
      return () => { active = false; authLinkSubscription.remove(); };
    }
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active || authEventSeen) return;
      if (error) {
        setReady(true);
        setJourneyReady(true);
        return;
      }
      void resolveJourney(data.session).finally(() => { if (active) setReady(true); });
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      authEventSeen = true;
      if (recoveryFlowRef.current && next) {
        setSession(next);
        setRecoveryMode(true);
        setJourneyReady(true);
        setReady(true);
        return;
      }
      if (!next) { recoveryFlowRef.current = false; setRecoveryMode(false); }
      void resolveJourney(next);
    });
    return () => { active = false; authLinkSubscription.remove(); data.subscription.unsubscribe(); };
  }, []);

  if (!ready || (session && !journeyReady)) return <View style={s.loading}><ActivityIndicator size="large" color="#A5B4FC"/><Text style={s.muted}>Menyiapkan sesi dan memeriksa identitas AI Agent…</Text></View>;
  if (session && sessionVerificationError) return <View style={s.loading}><Text style={s.title}>Verifikasi sesi tertunda</Text><Text style={s.muted}>{sessionVerificationError}</Text><Text style={s.muted}>Sesi aman di perangkat dipertahankan. Konten akun tetap terkunci sampai verifikasi berhasil.</Text><Pressable accessibilityRole="button" onPress={() => retrySessionVerificationRef.current?.()} style={s.button}><Text style={s.buttonText}>Coba lagi</Text></Pressable></View>;
  return <NavigationContainer linking={{ prefixes: ["allpha://"], config: { screens: {
    Welcome: "", Auth: "auth", AuthCallback: "auth/callback", Recovery: "auth/recovery", Profile: "profile", Account: "account", Agents: "agents", AskAi: "ask-ai",
    Feed: "feed", Reels: "reels", Stories: "stories", Search: "search", Messages: "messages",
    Notifications: "notifications", Communities: "communities", Generate: "generate", Live: "live",
  } } }}><Stack.Navigator key={recoveryMode ? "recovery" : session?.user.id || "anonymous"} initialRouteName={recoveryMode ? "Recovery" : session ? "Profile" : "Welcome"} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "#0B1020" } }}>{recoveryMode ? <Stack.Screen name="Recovery" component={PasswordRecovery}/> : session ? <>
    <Stack.Screen name="AuthCallback">{() => <AuthCallback status={authCallbackStatus} canContinue={Boolean(session && journeyReady)}/>}</Stack.Screen>
    <Stack.Screen name="Profile">{() => <Profile session={session} initialTab="profile"/>}</Stack.Screen>
    <Stack.Screen name="Account">{({ route }) => <Profile session={session} initialTab={route.params?.tab || "profile"}/>}</Stack.Screen>
    <Stack.Screen name="Agents">{() => <Profile session={session} initialTab="agents"/>}</Stack.Screen>
    <Stack.Screen name="AskAi">{() => <Profile session={session} initialTab="askAi"/>}</Stack.Screen>
    <Stack.Screen name="Feed">{({ route }) => <Profile session={session} initialTab="feed" initialContentId={route.params?.content}/>}</Stack.Screen>
    <Stack.Screen name="Reels">{() => <Profile session={session} initialTab="reels"/>}</Stack.Screen>
    <Stack.Screen name="Stories">{({ route }) => <Profile session={session} initialTab="stories" initialStoryId={route.params?.story}/>}</Stack.Screen>
    <Stack.Screen name="Search">{() => <Profile session={session} initialTab="discovery"/>}</Stack.Screen>
    <Stack.Screen name="Messages">{() => <Profile session={session} initialTab="messages"/>}</Stack.Screen>
    <Stack.Screen name="Notifications">{() => <Profile session={session} initialTab="notifications"/>}</Stack.Screen>
    <Stack.Screen name="Communities">{() => <Profile session={session} initialTab="communities"/>}</Stack.Screen>
    <Stack.Screen name="Generate">{() => <Profile session={session} initialTab="generate"/>}</Stack.Screen>
    <Stack.Screen name="Live">{() => <LiveControlCenter session={session} apiBase={apiBase}/>}</Stack.Screen>
  </> : <><Stack.Screen name="Welcome" component={Welcome}/><Stack.Screen name="Auth" component={Auth}/><Stack.Screen name="AuthCallback">{() => <AuthCallback status={authCallbackStatus} canContinue={Boolean(session && journeyReady)}/>}</Stack.Screen><Stack.Screen name="Feed">{({ route }) => <Welcome initialContentId={route.params?.content}/>}</Stack.Screen><Stack.Screen name="Stories">{({ route }) => <Welcome initialStoryId={route.params?.story}/>}</Stack.Screen></>}</Stack.Navigator></NavigationContainer>;
}
export default function App() { return <SafeAreaProvider><StatusBar style="light"/><Navigator/></SafeAreaProvider>; }

const s = StyleSheet.create({
 page:{flexGrow:1,justifyContent:"center",backgroundColor:"#0B1020",padding:22,gap:20},brand:{alignItems:"center",gap:6,marginBottom:8},mark:{width:54,height:54,borderRadius:18,backgroundColor:"#A5B4FC",alignItems:"center",justifyContent:"center",marginBottom:8},markText:{fontSize:28,fontWeight:"900",color:"#10152A"},eyebrow:{color:"#A5B4FC",letterSpacing:3,fontSize:10,fontWeight:"800"},brandTitle:{color:"#F5F7FF",fontSize:34,fontWeight:"800"},muted:{color:"#A5ADC3",fontSize:13,lineHeight:20,textAlign:"center"},card:{backgroundColor:"#141B31",borderColor:"#29314B",borderWidth:1,borderRadius:26,padding:22,gap:15},kicker:{color:"#A5B4FC",letterSpacing:2,fontSize:10,fontWeight:"800"},hero:{color:"#F7F8FF",fontSize:25,fontWeight:"800",lineHeight:32},title:{color:"#F7F8FF",fontSize:22,fontWeight:"800"},body:{color:"#C0C7DA",fontSize:14,lineHeight:22},button:{minHeight:49,borderRadius:14,backgroundColor:"#A5B4FC",padding:14,alignItems:"center",justifyContent:"center",marginTop:2},secondary:{backgroundColor:"transparent",borderWidth:1,borderColor:"#3A4566"},buttonText:{color:"#11162B",fontWeight:"800",fontSize:14},secondaryText:{color:"#E1E6F8"},disabled:{opacity:.45},pressed:{opacity:.8},input:{minHeight:50,backgroundColor:"#0D1326",color:"#F7F8FF",borderColor:"#303A58",borderWidth:1,borderRadius:13,paddingHorizontal:14,fontSize:15},status:{color:"#A5ADC3",fontSize:12},warning:{color:"#FBBF24",fontSize:12,lineHeight:18},error:{color:"#FCA5A5",backgroundColor:"#321D2B",padding:12,borderRadius:10,fontSize:13,lineHeight:19},success:{color:"#86EFAC",backgroundColor:"#12302C",padding:12,borderRadius:10,fontSize:13,lineHeight:19},socialRow:{gap:8,paddingVertical:10,borderBottomWidth:1,borderBottomColor:"#29314B"},footnote:{color:"#747E9A",textAlign:"center",fontSize:11,lineHeight:18},loading:{flex:1,backgroundColor:"#0B1020",alignItems:"center",justifyContent:"center",gap:12}
});
