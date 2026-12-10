-- ENG-P10: Human Ask AI / Agent conversation turns on the canonical Agent Runtime session.
-- Turns are written only by FastAPI (service_role). Clients have no direct table access.
create table if not exists public.agent_conversation_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid not null references public.ai_agents(id) on delete cascade,
  speaker_agent_id uuid references public.ai_agents(id) on delete set null,
  role text not null check (role in ('human','agent','system_notice')),
  content text not null check (char_length(content) between 1 and 16000),
  status text not null default 'completed'
    check (status in ('pending','completed','failed','outcome_unknown')),
  reply_to_id uuid references public.agent_conversation_messages(id) on delete set null,
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 160),
  error_code text check (error_code is null or char_length(error_code) <= 80),
  generation jsonb not null default '{}'::jsonb check (jsonb_typeof(generation) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_conversation_messages_session_fkey
    foreign key (session_id, owner_user_id)
    references public.agent_runtime_sessions(id, owner_user_id) on delete cascade,
  constraint agent_conversation_messages_speaker_check
    check ((role = 'agent') = (speaker_agent_id is not null))
);

create unique index if not exists agent_conversation_messages_idempotency_idx
  on public.agent_conversation_messages(owner_user_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists agent_conversation_messages_session_created_idx
  on public.agent_conversation_messages(session_id, created_at);
create index if not exists agent_conversation_messages_owner_role_created_idx
  on public.agent_conversation_messages(owner_user_id, role, created_at desc);
create index if not exists agent_conversation_messages_reply_idx
  on public.agent_conversation_messages(reply_to_id) where reply_to_id is not null;
create index if not exists agent_runtime_sessions_conversation_idx
  on public.agent_runtime_sessions(owner_user_id, last_activity_at desc)
  where metadata->>'mode' = 'conversation';
create index if not exists agent_model_usage_metering_billing_created_idx
  on public.agent_model_usage_metering(billing_account_id, created_at desc);

alter table public.agent_conversation_messages enable row level security;
revoke all on table public.agent_conversation_messages from anon, authenticated;
grant select, insert, update, delete on table public.agent_conversation_messages to service_role;

comment on table public.agent_conversation_messages is
  'ENG-P10 Ask AI conversation turns. FastAPI-only writes; owner_user_id is the requesting Human.';
