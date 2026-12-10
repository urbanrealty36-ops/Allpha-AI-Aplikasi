"""ENG-P25 disposable PostgreSQL verification for the Live Stage collaboration control plane.

Runs the canonical migration on a throwaway PostgreSQL 17 container (CI) or, when
ALLPHA_VERIFY_LOCAL_PSQL is set to a libpq connection string, on a local disposable database.
Exercises invitations, role changes, moderation, chat (mute/slow mode/hide), presence-based
reconnect recovery, media-room gating, webhook idempotency/usage and stage-event authorization.
"""
from __future__ import annotations

from pathlib import Path
import os
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[3]
MIGRATION = ROOT / "apps/api/supabase/migrations/20261210170000_eng_p25_live_stage_collaboration.sql"
NAME = "allpha-p25-live-" + uuid.uuid4().hex[:8]
LOCAL = os.getenv("ALLPHA_VERIFY_LOCAL_PSQL", "")
HOST = "11111111-1111-4111-8111-111111111111"
COHOST = "22222222-2222-4222-8222-222222222222"
VIEWER = "33333333-3333-4333-8333-333333333333"
STRANGER = "44444444-4444-4444-8444-444444444444"
MOD = "55555555-5555-4555-8555-555555555555"


def run(args: list[str], sql: str | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(args, input=sql, text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError(result.stdout + "\n" + result.stderr)
    return result


def psql(sql: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    base = ["psql", LOCAL] if LOCAL else ["docker", "exec", "-i", NAME, "psql", "-U", "postgres", "-d", "postgres"]
    result = run([*base, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"], sql, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout + "\n" + result.stderr)
    return result


def scalar(sql: str) -> str:
    return psql(sql).stdout.strip().splitlines()[-1].strip()


def expect_error(sql: str, marker: str) -> None:
    result = psql(sql, check=False)
    if result.returncode == 0 or marker not in result.stderr:
        raise AssertionError(f"expected {marker}; got rc={result.returncode} {result.stdout} {result.stderr}")


BOOTSTRAP = f"""
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create extension if not exists pgcrypto;
create or replace function auth.uid() returns uuid language sql stable as $uid$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $uid$;
create table auth.users(id uuid primary key);
create table public.profiles(id uuid primary key references auth.users(id), username text, display_name text not null default '');
create table public.conversations(id uuid primary key default gen_random_uuid(), kind text not null check (kind in ('human','agent')),
  title text check (title is null or length(title)<=120), created_by uuid);
create table public.conversation_participants(conversation_id uuid not null, user_id uuid, participant_type text not null,
  unique(conversation_id,user_id));
create table public.social_edges(actor_user_id uuid, target_user_id uuid, edge_type text, status text);
create table public.notifications(id uuid primary key default gen_random_uuid(), user_id uuid not null, category text not null,
  event_key text not null, title text not null, body text not null default '', payload jsonb not null default '{{}}'::jsonb,
  unique(user_id,event_key));
insert into auth.users values ('{HOST}'),('{COHOST}'),('{VIEWER}'),('{STRANGER}'),('{MOD}');
insert into public.profiles(id,username,display_name) values ('{HOST}','host','Host Satu');
"""


def main() -> None:
    if not MIGRATION.is_file():
        raise RuntimeError(f"Missing migration {MIGRATION}")
    if not LOCAL:
        run(["docker", "run", "-d", "--rm", "--name", NAME, "-e", "POSTGRES_PASSWORD=ci-only", "postgres:17-alpine"])
    try:
        if not LOCAL:
            streak = 0
            for _ in range(90):
                probe = run(["docker", "exec", NAME, "psql", "-U", "postgres", "-c", "select 1"], check=False)
                streak = streak + 1 if probe.returncode == 0 else 0
                if streak >= 3:
                    break
                time.sleep(1)
            else:
                raise RuntimeError("PostgreSQL did not become ready")
        psql(BOOTSTRAP)
        psql(MIGRATION.read_text())
        psql(MIGRATION.read_text())  # repeatable

        sid = scalar(f"select (public.create_live_session('{HOST}','Kelas Live','', 'public', null, 'create-key-1', 'classroom', true, 0, true)->'session'->>'id');")
        again = scalar(f"select (public.create_live_session('{HOST}','Kelas Live','', 'public', null, 'create-key-1')->>'outcome');")
        assert again == "replayed", again
        assert scalar(f"select count(*) from public.live_participants where session_id='{sid}' and participant_role='host'") == "1"

        # invitations + notification
        psql(f"select public.invite_live_participant('{sid}','{HOST}','{COHOST}','cohost','invite-cohost-1');")
        psql(f"select public.invite_live_participant('{sid}','{HOST}','{MOD}','moderator','invite-mod-1');")
        assert scalar(f"select count(*) from public.notifications where user_id='{COHOST}' and payload->>'kind'='live_invite'") == "1"
        expect_error(f"select public.invite_live_participant('{sid}','{VIEWER}','{STRANGER}','viewer','invite-bad-01');", "LIVE_SESSION_HOST_REQUIRED")
        assert scalar(f"select public.respond_live_invite('{sid}','{COHOST}',true,'accept-key-1')->>'outcome'") == "accepted"
        assert scalar(f"select public.respond_live_invite('{sid}','{MOD}',true,'accept-key-2')->>'outcome'") == "accepted"
        # cohost cannot invite a cohost but can invite a speaker
        expect_error(f"select public.invite_live_participant('{sid}','{COHOST}','{STRANGER}','cohost','invite-co-02');", "LIVE_STAGE_ROLE_REQUIRED")

        # public join + stage interactions
        psql(f"select public.join_live_session('{sid}','{VIEWER}','join-viewer-1');")
        expect_error(f"select public.append_live_stage_event('{sid}','{VIEWER}','stage_hand_raised','{{\"raised\":true}}','hand-early-1');", "LIVE_STAGE_PARTICIPANT_REQUIRED")
        version = scalar(f"select version from public.live_sessions where id='{sid}'")
        psql(f"select public.transition_live_session('{sid}','{HOST}',{version},'preparing','ready');")
        psql(f"select public.append_live_stage_event('{sid}','{VIEWER}','stage_hand_raised','{{\"raised\":true}}','hand-viewer-1');")
        assert scalar(f"select hand_raised from public.live_participants where session_id='{sid}' and user_id='{VIEWER}'") == "t"
        expect_error(f"select public.append_live_stage_event('{sid}','{VIEWER}','stage_slide_changed','{{\"slide_number\":2}}','slide-viewer-1');", "LIVE_STAGE_ROLE_REQUIRED")
        psql(f"select public.append_live_stage_event('{sid}','{COHOST}','stage_slide_changed','{{\"slide_number\":2}}','slide-cohost-1');")
        assert scalar(f"select stage_state->>'slide_number' from public.live_sessions where id='{sid}'") == "2"

        # cohost promotes the hand-raiser to speaker; hand is lowered
        psql(f"select public.change_live_participant_role('{sid}','{COHOST}','{VIEWER}','speaker','role-viewer-1');")
        assert scalar(f"select participant_role||':'||hand_raised from public.live_participants where session_id='{sid}' and user_id='{VIEWER}'") == "speaker:false"
        expect_error(f"select public.change_live_participant_role('{sid}','{COHOST}','{MOD}','viewer','role-mod-01');", "LIVE_STAGE_ROLE_REQUIRED")

        # chat, slow mode, mute and hide
        psql(f"select public.post_live_chat_message('{sid}','{VIEWER}','Halo semua','chat-viewer-1');")
        assert scalar(f"select public.post_live_chat_message('{sid}','{VIEWER}','Halo semua','chat-viewer-1')->>'outcome'") == "replayed"
        psql(f"select public.update_live_session_settings('{sid}','{MOD}',null,60,null,'settings-mod-1');")
        expect_error(f"select public.post_live_chat_message('{sid}','{VIEWER}','lagi','chat-viewer-2');", "LIVE_CHAT_SLOW_MODE")
        psql(f"select public.post_live_chat_message('{sid}','{HOST}','host bebas slow mode','chat-host-1');")
        psql(f"select public.update_live_session_settings('{sid}','{HOST}',null,0,null,'settings-host-1');")
        psql(f"select public.moderate_live_participant('{sid}','{MOD}','{VIEWER}','mute_chat',300,'spam','mute-viewer-1');")
        expect_error(f"select public.post_live_chat_message('{sid}','{VIEWER}','spam','chat-viewer-3');", "LIVE_CHAT_MUTED")
        expect_error(f"select public.moderate_live_participant('{sid}','{MOD}','{COHOST}','remove',null,'x','mod-cohost-1');", "LIVE_STAGE_ROLE_REQUIRED")
        expect_error(f"select public.moderate_live_participant('{sid}','{MOD}','{VIEWER}','revoke_publish',null,'x','mod-pub-001');", "LIVE_MODERATION_ROLE_REQUIRED")
        msg = scalar(f"select id from public.live_chat_messages where session_id='{sid}' and author_user_id='{VIEWER}' limit 1")
        psql(f"select public.hide_live_chat_message('{sid}','{MOD}','{msg}','spam','hide-msg-0001');")
        assert scalar(f"select hidden_at is not null from public.live_chat_messages where id='{msg}'") == "t"

        # live requires a media room
        version = scalar(f"select version from public.live_sessions where id='{sid}'")
        expect_error(f"select public.transition_live_session('{sid}','{HOST}',{version},'live','go');", "LIVE_MEDIA_PROVIDER_NOT_APPROVED")
        psql(f"select public.set_live_media_room('{sid}','{HOST}','livekit','allpha-live-{sid}');")
        psql(f"select public.transition_live_session('{sid}','{HOST}',{version},'live','go');")
        assert scalar(f"select status from public.live_sessions where id='{sid}'") == "live"

        # webhook idempotency + participant usage
        digest = "a" * 64
        psql(f"select public.record_live_media_webhook('livekit','EV1','participant_joined','allpha-live-{sid}','{VIEWER}','PA_1',now()-interval '120 seconds','{digest}');")
        assert scalar(f"select public.record_live_media_webhook('livekit','EV1','participant_joined','allpha-live-{sid}','{VIEWER}','PA_1',now(),'{digest}')->>'outcome'") == "replayed"
        psql(f"select public.record_live_media_webhook('livekit','EV2','participant_left','allpha-live-{sid}','{VIEWER}','PA_1',now(),'{digest}');")
        assert int(scalar(f"select duration_seconds from public.live_media_participant_usage where provider_participant_sid='PA_1'")) >= 119
        assert scalar(f"select media_state from public.live_sessions where id='{sid}'") == "active"

        # host heartbeat lost -> automatic reconnecting -> resumes when host returns
        psql(f"update public.live_sessions set host_last_seen_at=now()-interval '5 minutes' where id='{sid}';")
        psql(f"select public.heartbeat_live_presence('{sid}','{VIEWER}');")
        assert scalar(f"select status||':'||auto_reconnecting from public.live_sessions where id='{sid}'") == "reconnecting:true"
        psql(f"select public.heartbeat_live_presence('{sid}','{HOST}');")
        assert scalar(f"select status from public.live_sessions where id='{sid}'") == "live"

        # ban blocks rejoin; remove allows rejoin as viewer on a public session
        psql(f"select public.moderate_live_participant('{sid}','{HOST}','{VIEWER}','ban',null,'abuse','ban-viewer-01');")
        expect_error(f"select public.join_live_session('{sid}','{VIEWER}','join-viewer-2');", "LIVE_PARTICIPANT_REMOVED")
        psql(f"select public.join_live_session('{sid}','{STRANGER}','join-stranger-1');")
        psql(f"select public.moderate_live_participant('{sid}','{HOST}','{STRANGER}','remove',null,'off-topic','rm-stranger-1');")
        psql(f"select public.join_live_session('{sid}','{STRANGER}','join-stranger-2');")
        assert scalar(f"select status||':'||participant_role from public.live_participants where session_id='{sid}' and user_id='{STRANGER}'") == "joined:viewer"

        # report + moderator emergency stop + operator stop idempotent
        psql(f"select public.report_live_session('{sid}','{STRANGER}','spam','x',null,null,'report-key-1');")
        version = scalar(f"select version from public.live_sessions where id='{sid}'")
        psql(f"select public.transition_live_session('{sid}','{MOD}',{version},'moderation_stopped','emergency');")
        assert scalar(f"select public.operator_stop_live_session('{sid}','{STRANGER}','late op stop')->>'outcome'") == "replayed"

        # RLS: a stranger outside the session cannot read events
        psql(f"insert into auth.users values ('{uuid.UUID(int=7)}');")
        count = psql(
            f"set role authenticated; select set_config('request.jwt.claim.sub','{uuid.UUID(int=7)}',false);"
            f" select count(*) from public.live_stage_events where session_id='{sid}'; reset role;"
        ).stdout.strip().splitlines()[-1]
        assert count == "0", count
        print("ENG-P25 Live Stage verification passed")
    finally:
        if not LOCAL:
            run(["docker", "rm", "-f", NAME], check=False)


if __name__ == "__main__":
    main()
