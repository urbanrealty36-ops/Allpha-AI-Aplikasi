-- ENG-P16 Story engagement (views, reactions, replies) and ENG-P18/P20 social presence.
-- All writes go through the FastAPI service role; clients have no direct table access.
-- Forward-only and idempotent: re-running is safe. Rollback = drop the four tables
-- (no existing table or data is modified).

create table if not exists public.story_views (
  story_id uuid not null references public.content_items(id) on delete cascade,
  viewer_user_id uuid not null references auth.users(id) on delete cascade,
  first_viewed_at timestamptz not null default now(),
  last_viewed_at timestamptz not null default now(),
  primary key (story_id, viewer_user_id)
);
create index if not exists story_views_story_viewed_idx on public.story_views(story_id, last_viewed_at desc);
create index if not exists story_views_viewer_idx on public.story_views(viewer_user_id, last_viewed_at desc);

create table if not exists public.story_reactions (
  story_id uuid not null references public.content_items(id) on delete cascade,
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null check (reaction in ('like','love','laugh','wow','sad','fire')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (story_id, actor_user_id)
);
create index if not exists story_reactions_story_idx on public.story_reactions(story_id, updated_at desc);

create table if not exists public.story_replies (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.content_items(id) on delete cascade,
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  status text not null default 'visible' check (status in ('visible','hidden','removed')),
  created_at timestamptz not null default now()
);
create index if not exists story_replies_story_created_idx on public.story_replies(story_id, created_at desc);
create index if not exists story_replies_actor_created_idx on public.story_replies(actor_user_id, created_at desc);

create table if not exists public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'online' check (status in ('online','away','offline')),
  surface text not null default 'web' check (surface in ('web','native','api')),
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists user_presence_last_seen_idx on public.user_presence(last_seen_at desc);

alter table public.story_views enable row level security;
alter table public.story_reactions enable row level security;
alter table public.story_replies enable row level security;
alter table public.user_presence enable row level security;
revoke all on public.story_views, public.story_reactions, public.story_replies, public.user_presence
  from public, anon, authenticated;
grant all on public.story_views, public.story_reactions, public.story_replies, public.user_presence
  to service_role;
