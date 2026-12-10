-- ENG-P25 / ENG-P26 Live Stage collaboration (ADR-WP10-001: LiveKit Cloud approved 2026-12-10).
-- Promotes the former source-only control plane (20261120110000) into the canonical ledger and adds
-- invitations, role management, moderation, live chat, presence/reconnect, reports and the
-- LiveKit media-room/webhook/usage bookkeeping. FastAPI (service_role) is the only writer.
-- Additive only: creates new relations/functions; no existing table is altered or dropped.
begin;

-- ---------------------------------------------------------------- sessions
create table if not exists public.live_sessions (
  id uuid primary key default gen_random_uuid(),
  host_user_id uuid not null references auth.users(id) on delete restrict,
  conversation_id uuid references public.conversations(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 160),
  description text not null default '' check (char_length(description) <= 4000),
  template text not null default 'presentation' check (template in (
    'podcast_studio','talkshow','presentation','pitching_room','news_stage','product_marketing',
    'classroom','mentor_room','tutor_room','interview_room','analysis_room','collaboration_room',
    'panel_discussion','workshop','community_event')),
  visibility text not null default 'public' check (visibility in ('public','followers','private')),
  status text not null default 'planned' check (
    status in ('planned','preparing','live','paused','reconnecting','ended','cancelled','failed','moderation_stopped')
  ),
  provider_key text check (provider_key is null or provider_key in ('livekit')),
  provider_session_ref text check (provider_session_ref is null or char_length(provider_session_ref) between 1 and 200),
  media_state text not null default 'none' check (media_state in ('none','room_ready','active','ended','failed')),
  recording_state text not null default 'not_requested' check (
    recording_state in ('not_requested','consent_pending','consent_granted','processing','ready','failed','deleted')
  ),
  chat_enabled boolean not null default true,
  chat_slow_mode_seconds integer not null default 0 check (chat_slow_mode_seconds between 0 and 300),
  reactions_enabled boolean not null default true,
  stage_state jsonb not null default '{}'::jsonb check (jsonb_typeof(stage_state)='object'),
  host_last_seen_at timestamptz,
  auto_reconnecting boolean not null default false,
  reconnecting_since timestamptz,
  moderation_reason text check (moderation_reason is null or char_length(moderation_reason) <= 500),
  scheduled_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  version integer not null default 1 check (version > 0),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(host_user_id,idempotency_key),
  check ((status in ('live','paused','reconnecting') and started_at is not null) or status not in ('live','paused','reconnecting')),
  check (ended_at is null or status in ('ended','cancelled','failed','moderation_stopped'))
);
create unique index if not exists live_sessions_provider_ref_uidx
  on public.live_sessions(provider_key,provider_session_ref) where provider_session_ref is not null;
create index if not exists live_sessions_public_status_idx
  on public.live_sessions(status,scheduled_at desc,created_at desc) where visibility='public';
create index if not exists live_sessions_host_status_idx
  on public.live_sessions(host_user_id,status,created_at desc);
create index if not exists live_sessions_conversation_idx on public.live_sessions(conversation_id);

-- ------------------------------------------------------------ participants
create table if not exists public.live_participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  participant_role text not null check (participant_role in ('host','cohost','speaker','guest','viewer','moderator')),
  status text not null default 'invited' check (status in ('invited','joined','left','declined','removed')),
  invited_by uuid references auth.users(id) on delete set null,
  banned_at timestamptz,
  chat_muted_until timestamptz,
  media_publish_revoked boolean not null default false,
  hand_raised boolean not null default false,
  hand_raised_at timestamptz,
  last_seen_at timestamptz,
  recording_consent boolean not null default false,
  recording_consent_at timestamptz,
  invite_responded_at timestamptz,
  joined_at timestamptz,
  left_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(session_id,user_id),
  check ((recording_consent and recording_consent_at is not null) or not recording_consent),
  check (banned_at is null or status='removed')
);
create index if not exists live_participants_user_status_idx
  on public.live_participants(user_id,status,updated_at desc);
create index if not exists live_participants_session_role_idx
  on public.live_participants(session_id,participant_role,status);

-- ------------------------------------------------------------ stage events
create table if not exists public.live_stage_events (
  id uuid primary key default gen_random_uuid(),
  event_seq bigint generated always as identity,
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  event_type text not null check (event_type in (
    'session_created','session_settings_updated','participant_invited','invite_accepted','invite_declined',
    'participant_joined','participant_left','participant_removed','participant_banned','participant_unbanned',
    'participant_role_changed','participant_chat_muted','participant_chat_unmuted',
    'participant_publish_revoked','participant_publish_allowed',
    'session_preparing','session_live','session_paused','session_reconnecting',
    'session_ended','session_cancelled','session_failed','moderation_stopped',
    'media_room_ready','media_participant_joined','media_participant_left','media_room_finished',
    'recording_consent_updated','chat_message_hidden','session_reported',
    'stage_slide_changed','stage_annotation_added','stage_poll_created','stage_qa_submitted',
    'stage_hand_raised','stage_reaction_added'
  )),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload)='object'),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 200),
  created_at timestamptz not null default now(),
  unique(session_id,idempotency_key),
  unique(session_id,event_seq)
);
create index if not exists live_stage_events_session_seq_idx on public.live_stage_events(session_id,event_seq);
create index if not exists live_stage_events_reactions_idx
  on public.live_stage_events(session_id,created_at) where event_type='stage_reaction_added';

-- ---------------------------------------------------------------- chat
create table if not exists public.live_chat_messages (
  id uuid primary key default gen_random_uuid(),
  message_seq bigint generated always as identity,
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  author_user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  hidden_at timestamptz,
  hidden_by uuid references auth.users(id) on delete set null,
  hidden_reason text check (hidden_reason is null or char_length(hidden_reason) <= 300),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
  created_at timestamptz not null default now(),
  unique(session_id,author_user_id,idempotency_key)
);
create index if not exists live_chat_messages_session_seq_idx on public.live_chat_messages(session_id,message_seq);
create index if not exists live_chat_messages_author_idx on public.live_chat_messages(session_id,author_user_id,created_at desc);

-- ------------------------------------------------------------- reports
create table if not exists public.live_session_reports (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  reporter_user_id uuid not null references auth.users(id) on delete cascade,
  target_user_id uuid references auth.users(id) on delete set null,
  chat_message_id uuid references public.live_chat_messages(id) on delete set null,
  category text not null check (category in ('spam','harassment','hate','violence','sexual','misinformation','copyright','other')),
  details text not null default '' check (char_length(details) <= 1000),
  status text not null default 'open' check (status in ('open','dismissed','actioned')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
  created_at timestamptz not null default now(),
  unique(reporter_user_id,idempotency_key)
);
create index if not exists live_session_reports_status_idx on public.live_session_reports(status,created_at desc);

-- ------------------------------------------------- media webhooks & usage
create table if not exists public.live_media_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider_key text not null check (provider_key in ('livekit')),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  event_type text not null check (char_length(event_type) between 1 and 80),
  session_id uuid references public.live_sessions(id) on delete set null,
  provider_session_ref text,
  participant_identity text,
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique(provider_key,provider_event_id)
);
create index if not exists live_media_webhook_events_session_idx on public.live_media_webhook_events(session_id,occurred_at);

create table if not exists public.live_media_participant_usage (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  provider_key text not null check (provider_key in ('livekit')),
  provider_participant_sid text not null check (char_length(provider_participant_sid) between 1 and 200),
  joined_at timestamptz not null,
  left_at timestamptz,
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  unique(provider_key,provider_participant_sid)
);
create index if not exists live_media_participant_usage_session_idx on public.live_media_participant_usage(session_id,joined_at);

-- ------------------------------------------------------------ helpers
create or replace function public.is_live_session_member(p_session_id uuid,p_user_id uuid)
returns boolean
language sql stable security definer set search_path=public,pg_temp
as $$
  select exists (
    select 1 from public.live_sessions s
    where s.id=p_session_id and (
      s.host_user_id=p_user_id or exists (
        select 1 from public.live_participants p
        where p.session_id=s.id and p.user_id=p_user_id and p.status in ('invited','joined')
      )
    )
  );
$$;
revoke all on function public.is_live_session_member(uuid,uuid) from public,anon;
grant execute on function public.is_live_session_member(uuid,uuid) to authenticated,service_role;

create or replace function public.live_actor_role(p_session_id uuid,p_user_id uuid)
returns text
language sql stable security definer set search_path=public,pg_temp
as $$
  select p.participant_role from public.live_participants p
  where p.session_id=p_session_id and p.user_id=p_user_id and p.status='joined'
  union all
  select 'host' from public.live_sessions s where s.id=p_session_id and s.host_user_id=p_user_id
  limit 1;
$$;
revoke all on function public.live_actor_role(uuid,uuid) from public,anon,authenticated;
grant execute on function public.live_actor_role(uuid,uuid) to service_role;

create or replace function public.live_require_key(p_key text)
returns void language plpgsql immutable as $$
begin
  if p_key is null or char_length(p_key) not between 8 and 160 then
    raise exception 'LIVE_IDEMPOTENCY_KEY_INVALID' using errcode='22023';
  end if;
end;
$$;
revoke all on function public.live_require_key(text) from public,anon,authenticated;
grant execute on function public.live_require_key(text) to service_role;

-- ------------------------------------------------------------------ RLS
alter table public.live_sessions enable row level security;
alter table public.live_participants enable row level security;
alter table public.live_stage_events enable row level security;
alter table public.live_chat_messages enable row level security;
alter table public.live_session_reports enable row level security;
alter table public.live_media_webhook_events enable row level security;
alter table public.live_media_participant_usage enable row level security;

revoke all on public.live_sessions,public.live_participants,public.live_stage_events,public.live_chat_messages,
  public.live_session_reports,public.live_media_webhook_events,public.live_media_participant_usage
  from public,anon,authenticated;
-- Members may only read (Realtime change notifications); all writes go through FastAPI RPCs.
grant select on public.live_sessions,public.live_participants,public.live_stage_events,public.live_chat_messages to authenticated;
grant select,insert,update,delete on public.live_sessions,public.live_participants,public.live_stage_events,
  public.live_chat_messages,public.live_session_reports,public.live_media_webhook_events,
  public.live_media_participant_usage to service_role;

drop policy if exists live_sessions_participant_read on public.live_sessions;
create policy live_sessions_participant_read on public.live_sessions for select to authenticated
using (public.is_live_session_member(id,auth.uid()));
drop policy if exists live_participants_session_read on public.live_participants;
create policy live_participants_session_read on public.live_participants for select to authenticated
using (public.is_live_session_member(session_id,auth.uid()));
drop policy if exists live_stage_events_participant_read on public.live_stage_events;
create policy live_stage_events_participant_read on public.live_stage_events for select to authenticated
using (public.is_live_session_member(session_id,auth.uid()));
drop policy if exists live_chat_messages_participant_read on public.live_chat_messages;
create policy live_chat_messages_participant_read on public.live_chat_messages for select to authenticated
using (hidden_at is null and public.is_live_session_member(session_id,auth.uid()));

-- ------------------------------------------------------------ create
create or replace function public.create_live_session(
  p_host_user_id uuid,p_title text,p_description text,p_visibility text,
  p_scheduled_at timestamptz,p_idempotency_key text,
  p_template text default 'presentation',p_chat_enabled boolean default true,
  p_chat_slow_mode_seconds integer default 0,p_reactions_enabled boolean default true
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_conversation_id uuid;
begin
  perform public.live_require_key(p_idempotency_key);
  if p_visibility not in ('public','followers','private')
     or char_length(btrim(coalesce(p_title,''))) not between 1 and 160
     or char_length(coalesce(p_description,''))>4000
     or coalesce(p_chat_slow_mode_seconds,0) not between 0 and 300 then
    raise exception 'LIVE_SESSION_INPUT_INVALID' using errcode='22023';
  end if;
  select * into v_session from public.live_sessions
    where host_user_id=p_host_user_id and idempotency_key=p_idempotency_key for update;
  if found then
    if v_session.title<>btrim(p_title) or v_session.visibility<>p_visibility
       or v_session.scheduled_at is distinct from p_scheduled_at then
      raise exception 'LIVE_SESSION_IDEMPOTENCY_CONFLICT' using errcode='23505';
    end if;
    return jsonb_build_object('outcome','replayed','session',to_jsonb(v_session));
  end if;
  insert into public.conversations(kind,title,created_by)
    values('human',left('Live: '||btrim(p_title),120),p_host_user_id) returning id into v_conversation_id;
  insert into public.conversation_participants(conversation_id,user_id,participant_type)
    values(v_conversation_id,p_host_user_id,'human');
  insert into public.live_sessions(
    host_user_id,conversation_id,title,description,template,visibility,scheduled_at,idempotency_key,
    chat_enabled,chat_slow_mode_seconds,reactions_enabled,host_last_seen_at
  ) values(
    p_host_user_id,v_conversation_id,btrim(p_title),coalesce(p_description,''),coalesce(p_template,'presentation'),
    p_visibility,p_scheduled_at,p_idempotency_key,coalesce(p_chat_enabled,true),coalesce(p_chat_slow_mode_seconds,0),
    coalesce(p_reactions_enabled,true),now()
  ) returning * into v_session;
  insert into public.live_participants(session_id,user_id,participant_role,status,invited_by,joined_at,last_seen_at)
    values(v_session.id,p_host_user_id,'host','joined',p_host_user_id,now(),now());
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(v_session.id,p_host_user_id,'session_created',
      jsonb_build_object('status',v_session.status,'visibility',v_session.visibility,'template',v_session.template),
      p_idempotency_key);
  return jsonb_build_object('outcome','created','session',to_jsonb(v_session));
end;
$$;

create or replace function public.update_live_session_settings(
  p_session_id uuid,p_actor_user_id uuid,p_chat_enabled boolean,p_chat_slow_mode_seconds integer,
  p_reactions_enabled boolean,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_role text;
begin
  perform public.live_require_key(p_idempotency_key);
  v_role := public.live_actor_role(p_session_id,p_actor_user_id);
  if v_role is null or v_role not in ('host','cohost','moderator') then
    raise exception 'LIVE_MODERATION_ROLE_REQUIRED' using errcode='42501';
  end if;
  if p_chat_slow_mode_seconds is not null and p_chat_slow_mode_seconds not between 0 and 300 then
    raise exception 'LIVE_SESSION_INPUT_INVALID' using errcode='22023';
  end if;
  if exists (select 1 from public.live_stage_events where session_id=p_session_id and idempotency_key=p_idempotency_key) then
    select * into v_session from public.live_sessions where id=p_session_id;
    return jsonb_build_object('outcome','replayed','session',to_jsonb(v_session));
  end if;
  update public.live_sessions set
    chat_enabled=coalesce(p_chat_enabled,chat_enabled),
    chat_slow_mode_seconds=coalesce(p_chat_slow_mode_seconds,chat_slow_mode_seconds),
    reactions_enabled=coalesce(p_reactions_enabled,reactions_enabled),
    updated_at=now()
    where id=p_session_id and status not in ('ended','cancelled','failed','moderation_stopped')
    returning * into v_session;
  if not found then raise exception 'LIVE_SESSION_NOT_JOINABLE' using errcode='P0002'; end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_actor_user_id,'session_settings_updated',
      jsonb_build_object('chat_enabled',v_session.chat_enabled,'chat_slow_mode_seconds',v_session.chat_slow_mode_seconds,
                         'reactions_enabled',v_session.reactions_enabled),p_idempotency_key);
  return jsonb_build_object('outcome','updated','session',to_jsonb(v_session));
end;
$$;

-- ---------------------------------------------------------- invitations
create or replace function public.invite_live_participant(
  p_session_id uuid,p_host_user_id uuid,p_user_id uuid,p_role text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
  v_actor_role text; v_actor_name text;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  v_actor_role := public.live_actor_role(p_session_id,p_host_user_id);
  if v_actor_role is null or v_actor_role not in ('host','cohost') then
    raise exception 'LIVE_SESSION_HOST_REQUIRED' using errcode='42501';
  end if;
  if v_actor_role='cohost' and p_role not in ('speaker','guest','viewer') then
    raise exception 'LIVE_STAGE_ROLE_REQUIRED' using errcode='42501';
  end if;
  if v_session.status not in ('planned','preparing','live','paused','reconnecting') or p_user_id=v_session.host_user_id
     or p_role not in ('cohost','speaker','guest','viewer','moderator') then
    raise exception 'LIVE_INVITATION_INVALID' using errcode='22023';
  end if;
  if not exists (select 1 from auth.users where id=p_user_id) then
    raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002';
  end if;
  if exists (select 1 from public.live_stage_events where session_id=p_session_id and idempotency_key=p_idempotency_key) then
    select * into v_participant from public.live_participants where session_id=p_session_id and user_id=p_user_id;
    return jsonb_build_object('outcome','replayed','participant',to_jsonb(v_participant));
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if found then
    if v_participant.banned_at is not null then raise exception 'LIVE_PARTICIPANT_BANNED' using errcode='42501'; end if;
    if v_participant.status='joined' then
      raise exception 'LIVE_PARTICIPANT_ALREADY_JOINED' using errcode='23505';
    end if;
    update public.live_participants set participant_role=p_role,status='invited',invited_by=p_host_user_id,
      invite_responded_at=null,updated_at=now() where id=v_participant.id returning * into v_participant;
  else
    insert into public.live_participants(session_id,user_id,participant_role,status,invited_by)
      values(p_session_id,p_user_id,p_role,'invited',p_host_user_id) returning * into v_participant;
  end if;
  update public.live_sessions set recording_state='consent_pending',updated_at=now()
    where id=p_session_id and recording_state='consent_granted';
  if v_session.conversation_id is not null then
    insert into public.conversation_participants(conversation_id,user_id,participant_type)
      values(v_session.conversation_id,p_user_id,'human') on conflict do nothing;
  end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_host_user_id,'participant_invited',
      jsonb_build_object('participant_id',v_participant.id,'user_id',p_user_id,'role',p_role),
      p_idempotency_key);
  select coalesce(nullif(display_name,''),username,'Host') into v_actor_name from public.profiles where id=p_host_user_id;
  insert into public.notifications(user_id,category,event_key,title,body,payload)
    values(p_user_id,'social_activity','live_invite:'||v_participant.id::text||':'||left(p_idempotency_key,80),
      'Undangan Live Stage',
      left(coalesce(v_actor_name,'Host')||' mengundang Anda sebagai '||p_role||' di "'||v_session.title||'".',2000),
      jsonb_build_object('kind','live_invite','session_id',p_session_id,'participant_id',v_participant.id,'role',p_role,
                         'route','/live?session='||p_session_id::text))
    on conflict (user_id,event_key) do nothing;
  return jsonb_build_object('outcome','invited','participant',to_jsonb(v_participant));
end;
$$;

create or replace function public.respond_live_invite(
  p_session_id uuid,p_user_id uuid,p_accept boolean,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_session from public.live_sessions where id=p_session_id for share;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if not found then raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002'; end if;
  if (p_accept and v_participant.status='joined') or (not p_accept and v_participant.status='declined') then
    return jsonb_build_object('outcome','replayed','participant',to_jsonb(v_participant));
  end if;
  if v_participant.status<>'invited' then raise exception 'LIVE_INVITATION_INVALID' using errcode='22023'; end if;
  if p_accept and v_session.status not in ('planned','preparing','live','paused','reconnecting') then
    raise exception 'LIVE_SESSION_NOT_JOINABLE' using errcode='P0002';
  end if;
  update public.live_participants set
    status=case when p_accept then 'joined' else 'declined' end,
    joined_at=case when p_accept then coalesce(joined_at,now()) else joined_at end,
    last_seen_at=case when p_accept then now() else last_seen_at end,
    invite_responded_at=now(),left_at=null,updated_at=now()
    where id=v_participant.id returning * into v_participant;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_user_id,case when p_accept then 'invite_accepted' else 'invite_declined' end,
      jsonb_build_object('participant_id',v_participant.id,'role',v_participant.participant_role),p_idempotency_key)
    on conflict (session_id,idempotency_key) do nothing;
  return jsonb_build_object('outcome',case when p_accept then 'accepted' else 'declined' end,
    'participant',to_jsonb(v_participant));
end;
$$;

-- ------------------------------------------------------------ join/leave
create or replace function public.join_live_session(
  p_session_id uuid,p_user_id uuid,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_session from public.live_sessions where id=p_session_id for share;
  if not found or v_session.status not in ('planned','preparing','live','paused','reconnecting') then
    raise exception 'LIVE_SESSION_NOT_JOINABLE' using errcode='P0002';
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if found then
    if v_participant.banned_at is not null then raise exception 'LIVE_PARTICIPANT_REMOVED' using errcode='42501'; end if;
    if v_participant.status='joined' then
      update public.live_participants set last_seen_at=now(),updated_at=now() where id=v_participant.id
        returning * into v_participant;
      return jsonb_build_object('outcome','replayed','participant',to_jsonb(v_participant));
    end if;
    if v_participant.status in ('removed','declined','left') and v_participant.participant_role not in ('host')
       and v_session.visibility='private' and v_participant.status<>'left' then
      raise exception 'LIVE_SESSION_INVITE_REQUIRED' using errcode='42501';
    end if;
    update public.live_participants set status='joined',joined_at=coalesce(joined_at,now()),
      participant_role=case when v_participant.status in ('removed','declined') and participant_role not in ('host') then 'viewer' else participant_role end,
      invite_responded_at=case when v_participant.status='invited' then now() else invite_responded_at end,
      last_seen_at=now(),left_at=null,updated_at=now() where id=v_participant.id returning * into v_participant;
  else
    if v_session.visibility='private' then
      raise exception 'LIVE_SESSION_INVITE_REQUIRED' using errcode='42501';
    elsif v_session.visibility='followers' and not exists (
      select 1 from public.social_edges e
      where e.actor_user_id=p_user_id and e.target_user_id=v_session.host_user_id
        and e.edge_type='follow' and e.status='active'
    ) then
      raise exception 'LIVE_SESSION_FOLLOW_REQUIRED' using errcode='42501';
    end if;
    insert into public.live_participants(session_id,user_id,participant_role,status,joined_at,last_seen_at)
      values(p_session_id,p_user_id,'viewer','joined',now(),now()) returning * into v_participant;
    update public.live_sessions set recording_state='consent_pending',updated_at=now()
      where id=p_session_id and recording_state='consent_granted';
    if v_session.conversation_id is not null then
      insert into public.conversation_participants(conversation_id,user_id,participant_type)
        values(v_session.conversation_id,p_user_id,'human') on conflict do nothing;
    end if;
  end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_user_id,'participant_joined',
      jsonb_build_object('participant_id',v_participant.id,'role',v_participant.participant_role),
      p_idempotency_key)
    on conflict (session_id,idempotency_key) do nothing;
  return jsonb_build_object('outcome','joined','participant',to_jsonb(v_participant));
end;
$$;

create or replace function public.leave_live_session(
  p_session_id uuid,p_user_id uuid,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_participant public.live_participants%rowtype;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if not found then raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002'; end if;
  if v_participant.participant_role='host' then
    raise exception 'LIVE_HOST_MUST_END_SESSION' using errcode='42501';
  end if;
  if v_participant.status in ('joined','invited') then
    update public.live_participants set status='left',left_at=now(),hand_raised=false,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(p_session_id,p_user_id,'participant_left',
        jsonb_build_object('participant_id',v_participant.id,'role',v_participant.participant_role),
        p_idempotency_key)
      on conflict (session_id,idempotency_key) do nothing;
  end if;
  return jsonb_build_object('outcome','left','participant',to_jsonb(v_participant));
end;
$$;

-- ------------------------------------------------------ role management
create or replace function public.change_live_participant_role(
  p_session_id uuid,p_actor_user_id uuid,p_user_id uuid,p_role text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_actor_role text; v_participant public.live_participants%rowtype; v_previous text;
begin
  perform public.live_require_key(p_idempotency_key);
  v_actor_role := public.live_actor_role(p_session_id,p_actor_user_id);
  if v_actor_role is null or v_actor_role not in ('host','cohost') then
    raise exception 'LIVE_SESSION_HOST_REQUIRED' using errcode='42501';
  end if;
  if p_role not in ('cohost','speaker','guest','viewer','moderator') then
    raise exception 'LIVE_INVITATION_INVALID' using errcode='22023';
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if not found or v_participant.status not in ('invited','joined') then
    raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002';
  end if;
  if v_participant.participant_role='host' then raise exception 'LIVE_HOST_CANNOT_BE_REMOVED' using errcode='42501'; end if;
  if v_actor_role='cohost' and (p_role in ('cohost','moderator') or v_participant.participant_role in ('cohost','moderator')) then
    raise exception 'LIVE_STAGE_ROLE_REQUIRED' using errcode='42501';
  end if;
  if v_participant.participant_role=p_role then
    return jsonb_build_object('outcome','replayed','participant',to_jsonb(v_participant),'previous_role',p_role);
  end if;
  v_previous := v_participant.participant_role;
  update public.live_participants set participant_role=p_role,hand_raised=false,hand_raised_at=null,updated_at=now()
    where id=v_participant.id returning * into v_participant;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_actor_user_id,'participant_role_changed',
      jsonb_build_object('participant_id',v_participant.id,'user_id',p_user_id,'role',p_role,'previous_role',v_previous),
      p_idempotency_key)
    on conflict (session_id,idempotency_key) do nothing;
  return jsonb_build_object('outcome','changed','participant',to_jsonb(v_participant),'previous_role',v_previous);
end;
$$;

-- ----------------------------------------------------------- moderation
create or replace function public.moderate_live_participant(
  p_session_id uuid,p_actor_user_id uuid,p_user_id uuid,p_action text,p_duration_seconds integer,
  p_reason text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_actor_role text; v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
  v_event text;
begin
  perform public.live_require_key(p_idempotency_key);
  if p_action not in ('remove','ban','unban','mute_chat','unmute_chat','revoke_publish','allow_publish') then
    raise exception 'LIVE_MODERATION_ACTION_INVALID' using errcode='22023';
  end if;
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  v_actor_role := public.live_actor_role(p_session_id,p_actor_user_id);
  if v_actor_role is null or v_actor_role not in ('host','cohost','moderator') then
    raise exception 'LIVE_MODERATION_ROLE_REQUIRED' using errcode='42501';
  end if;
  if p_action in ('revoke_publish','allow_publish') and v_actor_role='moderator' then
    raise exception 'LIVE_MODERATION_ROLE_REQUIRED' using errcode='42501';
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if not found then raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002'; end if;
  if v_participant.participant_role='host' or p_user_id=p_actor_user_id then
    raise exception 'LIVE_HOST_CANNOT_BE_REMOVED' using errcode='42501';
  end if;
  if v_actor_role<>'host' and v_participant.participant_role in ('cohost','moderator') then
    raise exception 'LIVE_STAGE_ROLE_REQUIRED' using errcode='42501';
  end if;
  if exists (select 1 from public.live_stage_events where session_id=p_session_id and idempotency_key=p_idempotency_key) then
    return jsonb_build_object('outcome','replayed','action',p_action,'participant',to_jsonb(v_participant));
  end if;
  if p_action='remove' then
    update public.live_participants set status='removed',left_at=now(),hand_raised=false,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_removed';
  elsif p_action='ban' then
    update public.live_participants set status='removed',banned_at=now(),left_at=now(),hand_raised=false,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_banned';
  elsif p_action='unban' then
    update public.live_participants set banned_at=null,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_unbanned';
  elsif p_action='mute_chat' then
    if coalesce(p_duration_seconds,0) not between 30 and 86400 then
      raise exception 'LIVE_MODERATION_ACTION_INVALID' using errcode='22023';
    end if;
    update public.live_participants set chat_muted_until=now()+make_interval(secs=>p_duration_seconds),updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_chat_muted';
  elsif p_action='unmute_chat' then
    update public.live_participants set chat_muted_until=null,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_chat_unmuted';
  elsif p_action='revoke_publish' then
    update public.live_participants set media_publish_revoked=true,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_publish_revoked';
  else
    update public.live_participants set media_publish_revoked=false,updated_at=now()
      where id=v_participant.id returning * into v_participant;
    v_event := 'participant_publish_allowed';
  end if;
  if p_action in ('remove','ban') and v_session.conversation_id is not null then
    delete from public.conversation_participants
      where conversation_id=v_session.conversation_id and user_id=p_user_id;
  end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_actor_user_id,v_event,
      jsonb_build_object('participant_id',v_participant.id,'user_id',p_user_id,
        'reason',left(coalesce(p_reason,''),500),'duration_seconds',p_duration_seconds),p_idempotency_key);
  return jsonb_build_object('outcome','applied','action',p_action,'participant',to_jsonb(v_participant));
end;
$$;

-- Backwards-compatible wrapper used by the original host remove endpoint.
create or replace function public.remove_live_participant(
  p_session_id uuid,p_host_user_id uuid,p_user_id uuid,p_reason text,p_idempotency_key text
) returns jsonb
language sql security definer set search_path=public,pg_temp
as $$ select public.moderate_live_participant(p_session_id,p_host_user_id,p_user_id,'remove',null,p_reason,p_idempotency_key); $$;

-- ----------------------------------------------------------- lifecycle
create or replace function public.live_apply_transition(
  v_session public.live_sessions,p_actor_user_id uuid,p_next_status text,p_reason text,p_auto boolean default false
) returns public.live_sessions
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_event text; v_row public.live_sessions%rowtype;
begin
  v_event := case p_next_status
    when 'preparing' then 'session_preparing' when 'live' then 'session_live'
    when 'paused' then 'session_paused' when 'reconnecting' then 'session_reconnecting'
    when 'ended' then 'session_ended' when 'cancelled' then 'session_cancelled'
    when 'failed' then 'session_failed' else 'moderation_stopped' end;
  update public.live_sessions set status=p_next_status,version=version+1,
    started_at=case when p_next_status='live' then coalesce(started_at,now()) else started_at end,
    ended_at=case when p_next_status in ('ended','cancelled','failed','moderation_stopped') then now() else ended_at end,
    auto_reconnecting=(p_next_status='reconnecting' and p_auto),
    reconnecting_since=case when p_next_status='reconnecting' then coalesce(reconnecting_since,now()) else null end,
    moderation_reason=case when p_next_status='moderation_stopped' then left(coalesce(p_reason,''),500) else moderation_reason end,
    updated_at=now()
    where id=v_session.id returning * into v_row;
  if p_next_status in ('ended','cancelled','failed','moderation_stopped') then
    update public.live_participants set hand_raised=false,updated_at=now() where session_id=v_session.id and hand_raised;
  end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(v_session.id,p_actor_user_id,v_event,
      jsonb_build_object('status',p_next_status,'version',v_row.version,'reason',left(coalesce(p_reason,''),500),'automatic',p_auto),
      'transition:'||v_row.version::text);
  return v_row;
end;
$$;
revoke all on function public.live_apply_transition(public.live_sessions,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.live_apply_transition(public.live_sessions,uuid,text,text,boolean) to service_role;

create or replace function public.transition_live_session(
  p_session_id uuid,p_host_user_id uuid,p_expected_version integer,
  p_next_status text,p_reason text default null
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_role text;
begin
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  v_role := public.live_actor_role(p_session_id,p_host_user_id);
  if v_role is null or not (v_role='host' or (v_role in ('cohost','moderator') and p_next_status='moderation_stopped')
                            or (v_role='cohost' and p_next_status in ('paused','live') and v_session.status in ('live','paused'))) then
    raise exception 'LIVE_SESSION_HOST_REQUIRED' using errcode='42501';
  end if;
  if v_session.version<>p_expected_version then
    raise exception 'LIVE_SESSION_VERSION_CONFLICT' using errcode='40001';
  end if;
  if p_next_status='live' and (v_session.provider_key is null or v_session.provider_session_ref is null
                               or v_session.media_state not in ('room_ready','active')) then
    raise exception 'LIVE_MEDIA_PROVIDER_NOT_APPROVED' using errcode='42501';
  end if;
  if not (
    (v_session.status='planned' and p_next_status in ('preparing','cancelled'))
    or (v_session.status='preparing' and p_next_status in ('live','cancelled','failed'))
    or (v_session.status='live' and p_next_status in ('paused','reconnecting','ended','moderation_stopped'))
    or (v_session.status='paused' and p_next_status in ('live','reconnecting','ended','moderation_stopped'))
    or (v_session.status='reconnecting' and p_next_status in ('live','paused','ended','failed','moderation_stopped'))
  ) then raise exception 'LIVE_SESSION_TRANSITION_INVALID' using errcode='22023'; end if;
  v_session := public.live_apply_transition(v_session,p_host_user_id,p_next_status,p_reason,false);
  return jsonb_build_object('outcome','transitioned','session',to_jsonb(v_session));
end;
$$;

create or replace function public.operator_stop_live_session(
  p_session_id uuid,p_operator_user_id uuid,p_reason text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype;
begin
  if char_length(btrim(coalesce(p_reason,''))) not between 3 and 500 then
    raise exception 'LIVE_SESSION_INPUT_INVALID' using errcode='22023';
  end if;
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  if v_session.status in ('ended','cancelled','failed','moderation_stopped') then
    return jsonb_build_object('outcome','replayed','session',to_jsonb(v_session));
  end if;
  v_session := public.live_apply_transition(v_session,p_operator_user_id,'moderation_stopped','operator: '||btrim(p_reason),false);
  return jsonb_build_object('outcome','stopped','session',to_jsonb(v_session));
end;
$$;

create or replace function public.set_live_media_room(
  p_session_id uuid,p_actor_user_id uuid,p_provider_key text,p_provider_session_ref text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype;
begin
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  if v_session.host_user_id<>p_actor_user_id then raise exception 'LIVE_SESSION_HOST_REQUIRED' using errcode='42501'; end if;
  if v_session.status not in ('preparing','live','paused','reconnecting') or p_provider_key not in ('livekit')
     or char_length(coalesce(p_provider_session_ref,'')) not between 1 and 200 then
    raise exception 'LIVE_SESSION_TRANSITION_INVALID' using errcode='22023';
  end if;
  if v_session.provider_session_ref is not null and v_session.provider_session_ref<>p_provider_session_ref then
    raise exception 'LIVE_MEDIA_ROOM_CONFLICT' using errcode='23505';
  end if;
  if v_session.provider_session_ref is null or v_session.media_state in ('none','ended','failed') then
    update public.live_sessions set provider_key=p_provider_key,provider_session_ref=p_provider_session_ref,
      media_state='room_ready',updated_at=now() where id=p_session_id returning * into v_session;
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(p_session_id,p_actor_user_id,'media_room_ready',
        jsonb_build_object('provider',p_provider_key),'media-room:'||v_session.version::text||':'||extract(epoch from now())::bigint::text)
      on conflict (session_id,idempotency_key) do nothing;
  end if;
  return jsonb_build_object('outcome','ready','session',to_jsonb(v_session));
end;
$$;

-- Presence heartbeat with lazy failure recovery: if the host stops heartbeating while live the
-- session moves to reconnecting automatically; it resumes when the host returns, and fails after 15 minutes.
create or replace function public.heartbeat_live_presence(p_session_id uuid,p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
begin
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found then raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002'; end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id for update;
  if found and v_participant.status='joined' then
    update public.live_participants set last_seen_at=now() where id=v_participant.id;
  elsif v_session.host_user_id<>p_user_id then
    if found and v_participant.status='removed' then raise exception 'LIVE_PARTICIPANT_REMOVED' using errcode='42501'; end if;
  end if;
  if v_session.host_user_id=p_user_id then
    update public.live_sessions set host_last_seen_at=now() where id=p_session_id returning * into v_session;
    if v_session.status='reconnecting' and v_session.auto_reconnecting then
      v_session := public.live_apply_transition(v_session,p_user_id,'live','host_reconnected',true);
    end if;
  elsif v_session.status='live' and v_session.host_last_seen_at < now()-interval '60 seconds' then
    v_session := public.live_apply_transition(v_session,null,'reconnecting','host_heartbeat_lost',true);
  elsif v_session.status='reconnecting' and v_session.auto_reconnecting
        and v_session.reconnecting_since < now()-interval '15 minutes' then
    v_session := public.live_apply_transition(v_session,null,'failed','host_reconnect_timeout',true);
  end if;
  return jsonb_build_object('outcome','recorded','session',to_jsonb(v_session));
end;
$$;

-- ---------------------------------------------------------------- chat
create or replace function public.post_live_chat_message(
  p_session_id uuid,p_user_id uuid,p_body text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_participant public.live_participants%rowtype;
  v_message public.live_chat_messages%rowtype; v_last timestamptz;
begin
  perform public.live_require_key(p_idempotency_key);
  if char_length(btrim(coalesce(p_body,''))) not between 1 and 500 then
    raise exception 'LIVE_CHAT_MESSAGE_INVALID' using errcode='22023';
  end if;
  select * into v_message from public.live_chat_messages
    where session_id=p_session_id and author_user_id=p_user_id and idempotency_key=p_idempotency_key;
  if found then return jsonb_build_object('outcome','replayed','message',to_jsonb(v_message)); end if;
  select * into v_session from public.live_sessions where id=p_session_id for share;
  if not found or v_session.status not in ('preparing','live','paused','reconnecting') then
    raise exception 'LIVE_SESSION_NOT_JOINABLE' using errcode='P0002';
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id and status='joined' for update;
  if not found then raise exception 'LIVE_STAGE_PARTICIPANT_REQUIRED' using errcode='42501'; end if;
  if v_participant.participant_role not in ('host','cohost','moderator') then
    if not v_session.chat_enabled then raise exception 'LIVE_CHAT_DISABLED' using errcode='42501'; end if;
    if v_participant.chat_muted_until is not null and v_participant.chat_muted_until>now() then
      raise exception 'LIVE_CHAT_MUTED' using errcode='42501';
    end if;
    if v_session.chat_slow_mode_seconds>0 then
      select max(created_at) into v_last from public.live_chat_messages
        where session_id=p_session_id and author_user_id=p_user_id;
      if v_last is not null and v_last > now()-make_interval(secs=>v_session.chat_slow_mode_seconds) then
        raise exception 'LIVE_CHAT_SLOW_MODE' using errcode='54000';
      end if;
    end if;
  end if;
  insert into public.live_chat_messages(session_id,author_user_id,body,idempotency_key)
    values(p_session_id,p_user_id,btrim(p_body),p_idempotency_key) returning * into v_message;
  update public.live_participants set last_seen_at=now() where id=v_participant.id;
  return jsonb_build_object('outcome','posted','message',to_jsonb(v_message));
end;
$$;

create or replace function public.hide_live_chat_message(
  p_session_id uuid,p_actor_user_id uuid,p_message_id uuid,p_reason text,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_message public.live_chat_messages%rowtype; v_role text;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_message from public.live_chat_messages where id=p_message_id and session_id=p_session_id for update;
  if not found then raise exception 'LIVE_CHAT_MESSAGE_NOT_FOUND' using errcode='P0002'; end if;
  v_role := public.live_actor_role(p_session_id,p_actor_user_id);
  if v_message.author_user_id<>p_actor_user_id and (v_role is null or v_role not in ('host','cohost','moderator')) then
    raise exception 'LIVE_MODERATION_ROLE_REQUIRED' using errcode='42501';
  end if;
  if v_message.hidden_at is null then
    update public.live_chat_messages set hidden_at=now(),hidden_by=p_actor_user_id,
      hidden_reason=left(coalesce(p_reason,''),300) where id=p_message_id returning * into v_message;
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(p_session_id,p_actor_user_id,'chat_message_hidden',
        jsonb_build_object('message_id',p_message_id,'message_seq',v_message.message_seq),p_idempotency_key)
      on conflict (session_id,idempotency_key) do nothing;
  end if;
  return jsonb_build_object('outcome','hidden','message',to_jsonb(v_message));
end;
$$;

-- -------------------------------------------------------------- reports
create or replace function public.report_live_session(
  p_session_id uuid,p_reporter_user_id uuid,p_category text,p_details text,
  p_target_user_id uuid,p_chat_message_id uuid,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_report public.live_session_reports%rowtype;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_report from public.live_session_reports
    where reporter_user_id=p_reporter_user_id and idempotency_key=p_idempotency_key;
  if found then return jsonb_build_object('outcome','replayed','report',to_jsonb(v_report)); end if;
  if not exists (select 1 from public.live_sessions where id=p_session_id) then
    raise exception 'LIVE_SESSION_NOT_FOUND' using errcode='P0002';
  end if;
  if p_chat_message_id is not null and not exists (
    select 1 from public.live_chat_messages where id=p_chat_message_id and session_id=p_session_id) then
    raise exception 'LIVE_CHAT_MESSAGE_NOT_FOUND' using errcode='P0002';
  end if;
  insert into public.live_session_reports(session_id,reporter_user_id,target_user_id,chat_message_id,category,details,idempotency_key)
    values(p_session_id,p_reporter_user_id,p_target_user_id,p_chat_message_id,p_category,left(coalesce(p_details,''),1000),p_idempotency_key)
    returning * into v_report;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_reporter_user_id,'session_reported',jsonb_build_object('report_id',v_report.id,'category',p_category),
      'report:'||v_report.id::text);
  return jsonb_build_object('outcome','reported','report',to_jsonb(v_report));
end;
$$;

create or replace function public.review_live_session_report(
  p_report_id uuid,p_operator_user_id uuid,p_status text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_report public.live_session_reports%rowtype;
begin
  if p_status not in ('dismissed','actioned') then raise exception 'LIVE_SESSION_INPUT_INVALID' using errcode='22023'; end if;
  update public.live_session_reports set status=p_status,reviewed_by=p_operator_user_id,reviewed_at=now()
    where id=p_report_id returning * into v_report;
  if not found then raise exception 'LIVE_REPORT_NOT_FOUND' using errcode='P0002'; end if;
  return jsonb_build_object('outcome','reviewed','report',to_jsonb(v_report));
end;
$$;

-- ---------------------------------------------------- recording consent
create or replace function public.set_live_recording_consent(
  p_session_id uuid,p_user_id uuid,p_consent boolean,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_participant public.live_participants%rowtype; v_session public.live_sessions%rowtype;
  v_existing public.live_stage_events%rowtype;
begin
  perform public.live_require_key(p_idempotency_key);
  select * into v_session from public.live_sessions
    where id=p_session_id and status in ('preparing','live','paused','reconnecting') for share;
  if not found then raise exception 'LIVE_RECORDING_CONSENT_WINDOW_CLOSED' using errcode='P0001'; end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_user_id and status in ('invited','joined') for update;
  if not found then raise exception 'LIVE_PARTICIPANT_NOT_FOUND' using errcode='P0002'; end if;
  select * into v_existing from public.live_stage_events
    where session_id=p_session_id and idempotency_key=p_idempotency_key;
  if found then
    if v_existing.event_type<>'recording_consent_updated'
       or v_existing.payload->>'consent'<>p_consent::text
       or v_existing.payload->>'participant_id'<>v_participant.id::text then
      raise exception 'LIVE_IDEMPOTENCY_CONFLICT' using errcode='23505';
    end if;
    return jsonb_build_object('outcome','replayed','participant',to_jsonb(v_participant));
  end if;
  update public.live_participants set recording_consent=p_consent,
    recording_consent_at=case when p_consent then now() else null end,updated_at=now()
    where id=v_participant.id returning * into v_participant;
  update public.live_sessions s set recording_state=case
      when exists (select 1 from public.live_participants p
                   where p.session_id=p_session_id and p.status in ('invited','joined')
                     and not p.recording_consent) then 'consent_pending'
      else 'consent_granted' end,updated_at=now()
    where s.id=p_session_id;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_user_id,'recording_consent_updated',
      jsonb_build_object('participant_id',v_participant.id,'consent',p_consent),
      p_idempotency_key);
  return jsonb_build_object('outcome','saved','participant',to_jsonb(v_participant));
end;
$$;

-- ---------------------------------------------------------- stage events
create or replace function public.append_live_stage_event(
  p_session_id uuid,p_actor_user_id uuid,p_event_type text,p_payload jsonb,p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_event public.live_stage_events%rowtype; v_key text; v_session public.live_sessions%rowtype;
  v_participant public.live_participants%rowtype;
begin
  if p_event_type not in ('stage_slide_changed','stage_annotation_added','stage_poll_created',
                          'stage_qa_submitted','stage_hand_raised','stage_reaction_added')
     or jsonb_typeof(coalesce(p_payload,'{}'::jsonb))<>'object'
     or octet_length(coalesce(p_payload,'{}'::jsonb)::text)>16384 then
    raise exception 'LIVE_STAGE_EVENT_INVALID' using errcode='22023';
  end if;
  perform public.live_require_key(p_idempotency_key);
  for v_key in select jsonb_object_keys(coalesce(p_payload,'{}'::jsonb)) loop
    if v_key not in ('slide_number','document_id','annotation_id','page_number','poll_id','question_id',
                     'correlation_id','asset_id','raised','reaction','text') then
      raise exception 'LIVE_STAGE_EVENT_DETAIL_KEY_DENIED' using errcode='22023';
    end if;
  end loop;
  select * into v_event from public.live_stage_events
    where session_id=p_session_id and idempotency_key=p_idempotency_key;
  if found then
    if v_event.event_type<>p_event_type or v_event.payload<>p_payload then
      raise exception 'LIVE_IDEMPOTENCY_CONFLICT' using errcode='23505';
    end if;
    return jsonb_build_object('outcome','replayed','event',to_jsonb(v_event));
  end if;
  select * into v_session from public.live_sessions where id=p_session_id for update;
  if not found or v_session.status not in ('preparing','live','paused','reconnecting') then
    raise exception 'LIVE_STAGE_PARTICIPANT_REQUIRED' using errcode='42501';
  end if;
  select * into v_participant from public.live_participants
    where session_id=p_session_id and user_id=p_actor_user_id and status='joined' for update;
  if not found then raise exception 'LIVE_STAGE_PARTICIPANT_REQUIRED' using errcode='42501'; end if;
  if p_event_type='stage_hand_raised'
     and ((select count(*) from jsonb_object_keys(coalesce(p_payload,'{}'::jsonb)))<>1 or jsonb_typeof(p_payload->'raised')<>'boolean') then
    raise exception 'LIVE_HAND_RAISE_PAYLOAD_INVALID' using errcode='22023';
  end if;
  if p_event_type='stage_reaction_added' then
    if (select count(*) from jsonb_object_keys(coalesce(p_payload,'{}'::jsonb)))<>1
       or coalesce(p_payload->>'reaction','') not in ('like','clap','heart','laugh','wow') then
      raise exception 'LIVE_REACTION_PAYLOAD_INVALID' using errcode='22023';
    end if;
    if not v_session.reactions_enabled and v_participant.participant_role not in ('host','cohost','moderator') then
      raise exception 'LIVE_REACTIONS_DISABLED' using errcode='42501';
    end if;
  end if;
  if p_event_type='stage_qa_submitted'
     and (jsonb_typeof(p_payload->'text')<>'string' or char_length(btrim(p_payload->>'text')) not between 1 and 500) then
    raise exception 'LIVE_STAGE_EVENT_INVALID' using errcode='22023';
  end if;
  if p_event_type='stage_slide_changed'
     and (jsonb_typeof(p_payload->'slide_number')<>'number' or (p_payload->>'slide_number')::numeric<0) then
    raise exception 'LIVE_STAGE_EVENT_INVALID' using errcode='22023';
  end if;
  -- Viewers/guests may react, raise hands and submit Q&A; only host/cohost/speaker mutate shared Stage state.
  if p_event_type not in ('stage_qa_submitted','stage_hand_raised','stage_reaction_added')
     and v_participant.participant_role not in ('host','cohost','speaker') then
    raise exception 'LIVE_STAGE_ROLE_REQUIRED' using errcode='42501';
  end if;
  insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
    values(p_session_id,p_actor_user_id,p_event_type,p_payload,p_idempotency_key) returning * into v_event;
  if p_event_type='stage_hand_raised' then
    update public.live_participants set hand_raised=(p_payload->>'raised')::boolean,
      hand_raised_at=case when (p_payload->>'raised')::boolean then now() else null end,updated_at=now()
      where id=v_participant.id;
  elsif p_event_type='stage_slide_changed' then
    update public.live_sessions set stage_state=stage_state||jsonb_strip_nulls(jsonb_build_object(
      'slide_number',p_payload->'slide_number','document_id',p_payload->'document_id','slide_event_seq',v_event.event_seq)),
      updated_at=now() where id=p_session_id;
  end if;
  return jsonb_build_object('outcome','recorded','event',to_jsonb(v_event));
end;
$$;

-- ---------------------------------------------------- media webhooks
create or replace function public.record_live_media_webhook(
  p_provider_key text,p_provider_event_id text,p_event_type text,p_provider_session_ref text,
  p_participant_identity text,p_participant_sid text,p_occurred_at timestamptz,p_payload_digest text
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_session public.live_sessions%rowtype; v_user uuid; v_event_id uuid;
begin
  select * into v_session from public.live_sessions
    where provider_key=p_provider_key and provider_session_ref=p_provider_session_ref for update;
  insert into public.live_media_webhook_events(provider_key,provider_event_id,event_type,session_id,provider_session_ref,
      participant_identity,payload_digest,occurred_at)
    values(p_provider_key,p_provider_event_id,p_event_type,v_session.id,p_provider_session_ref,p_participant_identity,
      p_payload_digest,p_occurred_at)
    on conflict (provider_key,provider_event_id) do nothing returning id into v_event_id;
  if v_event_id is null then return jsonb_build_object('outcome','replayed'); end if;
  if v_session.id is null then return jsonb_build_object('outcome','ignored_unknown_room'); end if;
  begin v_user := p_participant_identity::uuid; exception when others then v_user := null; end;
  if p_event_type='participant_joined' and p_participant_sid is not null then
    insert into public.live_media_participant_usage(session_id,user_id,provider_key,provider_participant_sid,joined_at)
      values(v_session.id,v_user,p_provider_key,p_participant_sid,p_occurred_at)
      on conflict (provider_key,provider_participant_sid) do nothing;
    update public.live_sessions set media_state='active',updated_at=now() where id=v_session.id and media_state='room_ready';
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(v_session.id,v_user,'media_participant_joined',jsonb_build_object('user_id',v_user),'media:'||p_provider_event_id)
      on conflict (session_id,idempotency_key) do nothing;
  elsif p_event_type='participant_left' and p_participant_sid is not null then
    update public.live_media_participant_usage set left_at=p_occurred_at,
      duration_seconds=greatest(0,extract(epoch from (p_occurred_at-joined_at))::integer)
      where provider_key=p_provider_key and provider_participant_sid=p_participant_sid and left_at is null;
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(v_session.id,v_user,'media_participant_left',jsonb_build_object('user_id',v_user),'media:'||p_provider_event_id)
      on conflict (session_id,idempotency_key) do nothing;
  elsif p_event_type='room_finished' then
    update public.live_media_participant_usage set left_at=p_occurred_at,
      duration_seconds=greatest(0,extract(epoch from (p_occurred_at-joined_at))::integer)
      where session_id=v_session.id and left_at is null;
    update public.live_sessions set media_state='ended',updated_at=now() where id=v_session.id;
    insert into public.live_stage_events(session_id,actor_user_id,event_type,payload,idempotency_key)
      values(v_session.id,null,'media_room_finished','{}'::jsonb,'media:'||p_provider_event_id)
      on conflict (session_id,idempotency_key) do nothing;
  end if;
  return jsonb_build_object('outcome','recorded','session_id',v_session.id);
end;
$$;

-- ---------------------------------------------------------------- grants
do $$
declare f text;
begin
  foreach f in array array[
    'create_live_session(uuid,text,text,text,timestamptz,text,text,boolean,integer,boolean)',
    'update_live_session_settings(uuid,uuid,boolean,integer,boolean,text)',
    'invite_live_participant(uuid,uuid,uuid,text,text)',
    'respond_live_invite(uuid,uuid,boolean,text)',
    'join_live_session(uuid,uuid,text)',
    'leave_live_session(uuid,uuid,text)',
    'change_live_participant_role(uuid,uuid,uuid,text,text)',
    'moderate_live_participant(uuid,uuid,uuid,text,integer,text,text)',
    'remove_live_participant(uuid,uuid,uuid,text,text)',
    'transition_live_session(uuid,uuid,integer,text,text)',
    'operator_stop_live_session(uuid,uuid,text)',
    'set_live_media_room(uuid,uuid,text,text)',
    'heartbeat_live_presence(uuid,uuid)',
    'post_live_chat_message(uuid,uuid,text,text)',
    'hide_live_chat_message(uuid,uuid,uuid,text,text)',
    'report_live_session(uuid,uuid,text,text,uuid,uuid,text)',
    'review_live_session_report(uuid,uuid,text)',
    'set_live_recording_consent(uuid,uuid,boolean,text)',
    'append_live_stage_event(uuid,uuid,text,jsonb,text)',
    'record_live_media_webhook(text,text,text,text,text,text,timestamptz,text)'
  ] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end
$$;

-- Realtime change notifications (clients refetch through FastAPI; RLS limits rows to members).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime') then
    foreach t in array array['live_stage_events','live_chat_messages'] loop
      if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end
$$;

commit;
