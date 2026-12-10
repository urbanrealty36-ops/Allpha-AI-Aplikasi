-- ENG-P24: Live AI Character spatial sessions, presence and in-scene events.
-- Additive only. Every read/write is mediated by authenticated FastAPI using the
-- server-side service role; clients have no table grants or policies.
begin;

create table if not exists public.live_character_sessions (
 id uuid primary key default gen_random_uuid(),
 owner_user_id uuid not null references auth.users(id) on delete cascade,
 agent_id uuid not null references public.ai_agents(id) on delete cascade,
 asset_id uuid not null,
 asset_version integer not null check (asset_version >= 1),
 title text not null check (char_length(btrim(title)) between 1 and 120),
 visibility text not null default 'private' check (visibility in ('private','public')),
 status text not null default 'lobby' check (status in ('lobby','live','paused','ended','failed')),
 state_version integer not null default 1 check (state_version >= 1),
 character_state jsonb not null default jsonb_build_object(
   'position', jsonb_build_array(0,0,0), 'rotation_y', 0, 'animation', 'idle',
   'expression', 'neutral', 'gaze', 'audience', 'gesture', null, 'speaking', false),
 bounds_half_extent_m numeric(6,2) not null default 8 check (bounds_half_extent_m between 2 and 50),
 event_seq bigint not null default 0 check (event_seq >= 0),
 idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
 failure_reason text,
 started_at timestamptz,
 ended_at timestamptz,
 last_activity_at timestamptz not null default now(),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 constraint live_character_sessions_asset_fk foreign key (asset_id, asset_version)
   references public.spatial_asset_versions(asset_id, version) on delete restrict,
 constraint live_character_sessions_owner_idempotency_uq unique (owner_user_id, idempotency_key),
 constraint live_character_sessions_state_object check (jsonb_typeof(character_state) = 'object')
);

create table if not exists public.live_character_participants (
 session_id uuid not null references public.live_character_sessions(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 role text not null check (role in ('host','viewer')),
 avatar_position jsonb not null default jsonb_build_array(0,0,4),
 joined_at timestamptz not null default now(),
 last_seen_at timestamptz not null default now(),
 left_at timestamptz,
 primary key (session_id, user_id),
 constraint live_character_participants_position_array check (jsonb_typeof(avatar_position) = 'array' and jsonb_array_length(avatar_position) = 3)
);

create table if not exists public.live_character_events (
 id uuid primary key default gen_random_uuid(),
 session_id uuid not null references public.live_character_sessions(id) on delete cascade,
 seq bigint not null check (seq >= 1),
 actor_type text not null check (actor_type in ('human','agent','system')),
 actor_user_id uuid references auth.users(id) on delete set null,
 actor_agent_id uuid references public.ai_agents(id) on delete set null,
 event_type text not null check (event_type in (
   'presence.join','presence.leave','chat.message','character.reply','character.intent',
   'character.move','participant.move','session.status','character.reply_failed')),
 payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 16384),
 client_event_id text check (client_event_id is null or char_length(client_event_id) between 8 and 160),
 created_at timestamptz not null default now(),
 constraint live_character_events_session_seq_uq unique (session_id, seq)
);
create unique index if not exists live_character_events_client_idem_uq
  on public.live_character_events(session_id, actor_user_id, client_event_id) where client_event_id is not null;
create index if not exists live_character_sessions_owner_updated_idx on public.live_character_sessions(owner_user_id, updated_at desc);
create index if not exists live_character_sessions_public_active_idx on public.live_character_sessions(last_activity_at desc)
  where visibility = 'public' and status in ('lobby','live','paused');
create index if not exists live_character_participants_user_idx on public.live_character_participants(user_id, last_seen_at desc);

alter table public.live_character_sessions enable row level security;
alter table public.live_character_participants enable row level security;
alter table public.live_character_events enable row level security;
revoke all on public.live_character_sessions, public.live_character_participants, public.live_character_events from public, anon, authenticated;
grant all on public.live_character_sessions, public.live_character_participants, public.live_character_events to service_role;

-- Single atomic writer for session status, character state and the ordered event log.
create or replace function public.live_character_apply(
 p_session_id uuid,
 p_actor_type text,
 p_actor_user_id uuid,
 p_actor_agent_id uuid,
 p_event_type text,
 p_payload jsonb,
 p_client_event_id text default null,
 p_expected_state_version integer default null,
 p_next_status text default null,
 p_state_patch jsonb default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $function$
declare
 v_session public.live_character_sessions%rowtype;
 v_event public.live_character_events%rowtype;
 v_changed boolean := false;
begin
 if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
  raise exception 'LIVE_CHARACTER_EVENT_INVALID' using errcode = '22023';
 end if;
 select * into v_session from public.live_character_sessions where id = p_session_id for update;
 if not found then
  raise exception 'LIVE_CHARACTER_SESSION_NOT_FOUND' using errcode = 'P0002';
 end if;
 if p_client_event_id is not null then
  select * into v_event from public.live_character_events
   where session_id = p_session_id and actor_user_id is not distinct from p_actor_user_id and client_event_id = p_client_event_id;
  if found then
   return jsonb_build_object('duplicate', true, 'session', to_jsonb(v_session), 'event', to_jsonb(v_event));
  end if;
 end if;
 if v_session.status in ('ended','failed') then
  raise exception 'LIVE_CHARACTER_SESSION_CLOSED' using errcode = '55000';
 end if;
 if p_expected_state_version is not null and p_expected_state_version <> v_session.state_version then
  raise exception 'LIVE_CHARACTER_VERSION_CONFLICT' using errcode = '40001';
 end if;
 if p_next_status is not null and p_next_status <> v_session.status then
  if not (
   (v_session.status = 'lobby' and p_next_status in ('live','ended','failed')) or
   (v_session.status = 'live' and p_next_status in ('paused','ended','failed')) or
   (v_session.status = 'paused' and p_next_status in ('live','ended','failed'))
  ) then
   raise exception 'LIVE_CHARACTER_TRANSITION_INVALID' using errcode = '55000';
  end if;
  v_session.status := p_next_status;
  if p_next_status = 'live' and v_session.started_at is null then v_session.started_at := now(); end if;
  if p_next_status in ('ended','failed') then v_session.ended_at := now(); end if;
  if p_next_status = 'failed' then v_session.failure_reason := left(coalesce(p_payload->>'reason','unspecified'), 200); end if;
  v_changed := true;
 end if;
 if p_state_patch is not null then
  if jsonb_typeof(p_state_patch) <> 'object' then
   raise exception 'LIVE_CHARACTER_STATE_INVALID' using errcode = '22023';
  end if;
  if v_session.status not in ('live') then
   raise exception 'LIVE_CHARACTER_NOT_LIVE' using errcode = '55000';
  end if;
  v_session.character_state := v_session.character_state || p_state_patch;
  v_changed := true;
 end if;
 if v_changed then v_session.state_version := v_session.state_version + 1; end if;
 v_session.event_seq := v_session.event_seq + 1;
 update public.live_character_sessions set
  status = v_session.status, started_at = v_session.started_at, ended_at = v_session.ended_at,
  failure_reason = v_session.failure_reason, character_state = v_session.character_state,
  state_version = v_session.state_version, event_seq = v_session.event_seq,
  last_activity_at = now(), updated_at = now()
 where id = p_session_id;
 insert into public.live_character_events(session_id, seq, actor_type, actor_user_id, actor_agent_id, event_type, payload, client_event_id)
 values (p_session_id, v_session.event_seq, p_actor_type, p_actor_user_id, p_actor_agent_id, p_event_type,
         p_payload || jsonb_build_object('state_version', v_session.state_version, 'status', v_session.status), p_client_event_id)
 returning * into v_event;
 select * into v_session from public.live_character_sessions where id = p_session_id;
 return jsonb_build_object('duplicate', false, 'session', to_jsonb(v_session), 'event', to_jsonb(v_event));
end
$function$;
revoke all on function public.live_character_apply(uuid,text,uuid,uuid,text,jsonb,text,integer,text,jsonb) from public, anon, authenticated;
grant execute on function public.live_character_apply(uuid,text,uuid,uuid,text,jsonb,text,integer,text,jsonb) to service_role;

commit;
