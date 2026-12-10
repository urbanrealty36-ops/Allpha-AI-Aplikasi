import base64
import hashlib
import json
import time
from pathlib import Path

import jwt
import pytest
from fastapi.testclient import TestClient

from allpha_api import live_api, live_livekit
from allpha_api.auth import current_user
from allpha_api.main import app

HOST = "11111111-1111-4111-8111-111111111111"
VIEWER = "33333333-3333-4333-8333-333333333333"
SESSION = "22222222-2222-4222-8222-222222222222"
MIGRATION = Path(__file__).parents[1] / "supabase" / "migrations" / "20261210170000_eng_p25_live_stage_collaboration.sql"
SECRET = "test-livekit-secret-value-0123456789"


@pytest.fixture
def as_user():
    def _set(user_id: str):
        app.dependency_overrides[current_user] = lambda: {"id": user_id, "email": "live@example.invalid"}
    yield _set
    app.dependency_overrides.pop(current_user, None)


@pytest.fixture
def livekit_env(monkeypatch):
    monkeypatch.setenv("LIVEKIT_URL", "wss://allpha-test.livekit.cloud")
    monkeypatch.setenv("LIVEKIT_API_KEY", "APItestkey")
    monkeypatch.setenv("LIVEKIT_API_SECRET", SECRET)


def _session(**overrides):
    base = {"id": SESSION, "host_user_id": HOST, "title": "Stage", "status": "preparing", "version": 2,
            "visibility": "public", "provider_key": None, "provider_session_ref": None, "media_state": "none"}
    return {**base, **overrides}


def test_create_session_passes_template_and_chat_settings(monkeypatch, as_user):
    captured = {}

    async def fake_rpc(name, payload):
        captured[name] = payload
        return {"outcome": "created", "session": _session(status="planned", provider_session_ref="hidden")}

    monkeypatch.delenv("LIVEKIT_URL", raising=False)
    monkeypatch.setattr(live_api, "_rpc", fake_rpc)
    as_user(HOST)
    response = TestClient(app).post("/v1/live/sessions", json={
        "title": "Stage", "template": "podcast_studio", "chat_slow_mode_seconds": 10, "idempotency_key": "live-create-001"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert "provider_session_ref" not in body["session"]
    assert body["media_plane"]["status"] == "not_configured"
    assert body["media_plane"]["activation_allowed"] is False
    assert captured["create_live_session"]["p_template"] == "podcast_studio"
    assert captured["create_live_session"]["p_chat_slow_mode_seconds"] == 10


def test_go_live_without_livekit_credentials_fails_closed(monkeypatch, as_user):
    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        assert path == "live_sessions"
        return [_session()]

    async def forbidden_rpc(name, payload):
        raise AssertionError("must not transition without a media room")

    monkeypatch.delenv("LIVEKIT_URL", raising=False)
    monkeypatch.setattr(live_api, "_db", fake_db)
    monkeypatch.setattr(live_api, "_rpc", forbidden_rpc)
    as_user(HOST)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/transition",
                                    json={"expected_version": 2, "next_status": "live"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "LIVE_MEDIA_PROVIDER_NOT_CONFIGURED"


def test_go_live_creates_livekit_room_before_transition(monkeypatch, as_user, livekit_env):
    calls = []

    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        return [_session()]

    async def fake_room_service(config, method, body, room):
        calls.append(("livekit", method, body["name"]))
        return {"name": body["name"]}

    async def fake_rpc(name, payload):
        calls.append(("rpc", name))
        if name == "set_live_media_room":
            assert payload["p_provider_session_ref"] == f"allpha-live-{SESSION}"
            return {"session": _session(provider_key="livekit", provider_session_ref=payload["p_provider_session_ref"], media_state="room_ready")}
        return {"outcome": "transitioned", "session": _session(status="live", version=3, provider_key="livekit",
                                                                 provider_session_ref=f"allpha-live-{SESSION}", media_state="room_ready")}

    monkeypatch.setattr(live_api, "_db", fake_db)
    monkeypatch.setattr(live_api, "_rpc", fake_rpc)
    monkeypatch.setattr(live_livekit, "_room_service", fake_room_service)
    as_user(HOST)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/transition",
                                    json={"expected_version": 2, "next_status": "live"})
    assert response.status_code == 200, response.text
    assert calls == [("livekit", "CreateRoom", f"allpha-live-{SESSION}"), ("rpc", "set_live_media_room"),
                     ("rpc", "transition_live_session")]
    assert response.json()["media_plane"]["publish_subscribe_tokens_available"] is True


@pytest.mark.parametrize("role,revoked,can_publish", [("viewer", False, False), ("moderator", False, False),
                                                      ("speaker", False, True), ("speaker", True, False), ("host", False, True)])
def test_media_token_is_role_scoped_and_short_lived(monkeypatch, as_user, livekit_env, role, revoked, can_publish):
    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        if path == "live_sessions":
            return [_session(status="live", provider_key="livekit", provider_session_ref=f"allpha-live-{SESSION}", media_state="active")]
        if path == "live_participants":
            return [{"id": "p1", "user_id": VIEWER, "participant_role": role, "status": "joined", "media_publish_revoked": revoked}]
        if path == "profiles":
            return [{"id": VIEWER, "display_name": "Pemirsa"}]
        raise AssertionError(path)

    monkeypatch.setattr(live_api, "_db", fake_db)
    as_user(VIEWER)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/media-token")
    assert response.status_code == 200, response.text
    body = response.json()
    claims = jwt.decode(body["token"], SECRET, algorithms=["HS256"])
    assert claims["iss"] == "APItestkey" and claims["sub"] == VIEWER
    assert claims["video"]["room"] == f"allpha-live-{SESSION}"
    assert claims["video"]["canPublish"] is can_publish
    assert claims["video"]["canPublishData"] is False
    assert claims["exp"] - time.time() <= 300
    assert body["server_url"] == "wss://allpha-test.livekit.cloud"


def test_media_token_requires_joined_participant(monkeypatch, as_user, livekit_env):
    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        if path == "live_sessions":
            return [_session(status="live", provider_session_ref="allpha-live-x", media_state="active")]
        return []

    monkeypatch.setattr(live_api, "_db", fake_db)
    as_user(VIEWER)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/media-token")
    assert response.status_code == 403


def _signed(body: bytes, secret: str = SECRET) -> str:
    digest = base64.b64encode(hashlib.sha256(body).digest()).decode()
    return jwt.encode({"iss": "APItestkey", "exp": int(time.time()) + 60, "sha256": digest}, secret, algorithm="HS256")


def test_livekit_webhook_verifies_signature_and_records_event(monkeypatch, livekit_env):
    recorded = {}

    async def fake_rpc(name, payload):
        recorded[name] = payload
        return {"outcome": "recorded"}

    monkeypatch.setattr(live_api, "_rpc", fake_rpc)
    body = json.dumps({"event": "participant_joined", "id": "EV_1", "createdAt": int(time.time()),
                       "room": {"name": f"allpha-live-{SESSION}"}, "participant": {"identity": VIEWER, "sid": "PA_1"}}).encode()
    client = TestClient(app)
    ok = client.post("/v1/live/webhooks/livekit", content=body, headers={"Authorization": _signed(body)})
    assert ok.status_code == 200, ok.text
    assert recorded["record_live_media_webhook"]["p_participant_sid"] == "PA_1"
    tampered = client.post("/v1/live/webhooks/livekit", content=body + b" ", headers={"Authorization": _signed(body)})
    assert tampered.status_code == 401
    forged = client.post("/v1/live/webhooks/livekit", content=body, headers={"Authorization": _signed(body, "wrong-secret-0123456789abcdef")})
    assert forged.status_code == 401


def test_moderation_ban_revokes_livekit_participant(monkeypatch, as_user, livekit_env):
    removed = []

    async def fake_rpc(name, payload):
        assert name == "moderate_live_participant" and payload["p_action"] == "ban"
        return {"outcome": "applied", "participant": {"user_id": VIEWER, "participant_role": "viewer", "status": "removed"}}

    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        return [_session(status="live", provider_key="livekit", provider_session_ref="allpha-live-room", media_state="active")]

    async def fake_room_service(config, method, body, room):
        removed.append((method, body.get("identity")))
        return {}

    monkeypatch.setattr(live_api, "_rpc", fake_rpc)
    monkeypatch.setattr(live_api, "_db", fake_db)
    monkeypatch.setattr(live_livekit, "_room_service", fake_room_service)
    as_user(HOST)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/participants/{VIEWER}/moderate",
                                    json={"action": "ban", "reason": "abuse", "idempotency_key": "ban-viewer-0001"})
    assert response.status_code == 200, response.text
    assert removed == [("RemoveParticipant", VIEWER)]
    assert response.json()["media_synced"] is True


def test_sync_returns_presence_delta_and_rejects_removed_users(monkeypatch, as_user):
    async def fake_db(method, path, *, params=None, payload=None, prefer=None):
        if path == "live_sessions":
            return [_session(status="live")]
        if path == "live_participants":
            if params.get("user_id") == f"eq.{VIEWER}":
                return [{"id": "p2", "user_id": VIEWER, "participant_role": "viewer", "status": "joined"}]
            return [{"id": "p2", "user_id": VIEWER, "participant_role": "viewer", "status": "joined",
                     "last_seen_at": "2999-01-01T00:00:00+00:00"}]
        if path == "live_stage_events":
            if params.get("event_type") == "eq.stage_reaction_added":
                return [{"payload": {"reaction": "clap"}}, {"payload": {"reaction": "clap"}}]
            return [{"id": "e", "event_seq": 9, "event_type": "chat_message_hidden", "payload": {"message_id": "m1"}}]
        if path == "live_chat_messages":
            return [{"id": "m2", "message_seq": 4, "author_user_id": VIEWER, "body": "halo"}]
        if path == "profiles":
            return []
        raise AssertionError(path)

    async def fake_rpc(name, payload):
        assert name == "heartbeat_live_presence"
        return {"session": {"status": "live"}}

    monkeypatch.setattr(live_api, "_db", fake_db)
    monkeypatch.setattr(live_api, "_rpc", fake_rpc)
    as_user(VIEWER)
    response = TestClient(app).post(f"/v1/live/sessions/{SESSION}/sync", json={"after_event_seq": 3, "after_chat_seq": 1})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["next_event_seq"] == 9 and body["next_chat_seq"] == 4
    assert body["hidden_chat_message_ids"] == ["m1"]
    assert body["reactions"] == {"clap": 2}
    assert body["online_count"] == 1


def test_stage_event_contract_validates_payloads():
    from pydantic import ValidationError

    assert live_api.LiveStageEventCreate(event_type="stage_hand_raised", payload={"raised": True}, idempotency_key="hand-0001")
    assert live_api.LiveStageEventCreate(event_type="stage_slide_changed", payload={"slide_number": 3}, idempotency_key="slide-0001")
    for event_type, payload in [("stage_hand_raised", {"raised": "yes"}), ("stage_reaction_added", {"reaction": "boom"}),
                                ("stage_qa_submitted", {"text": " "}), ("stage_slide_changed", {"slide_number": -1})]:
        with pytest.raises(ValidationError):
            live_api.LiveStageEventCreate(event_type=event_type, payload=payload, idempotency_key="bad-payload-01")


def test_migration_keeps_service_role_only_writes_and_role_gates():
    sql = MIGRATION.read_text()
    assert "grant select on public.live_sessions,public.live_participants,public.live_stage_events,public.live_chat_messages to authenticated;" in sql
    assert "execute format('revoke all on function public.%s from public,anon,authenticated', f);" in sql
    assert "and v_participant.participant_role not in ('host','cohost','speaker') then" in sql
    assert "LIVE_MEDIA_PROVIDER_NOT_APPROVED" in sql
    assert "LIVE_CHAT_SLOW_MODE" in sql and "LIVE_CHAT_MUTED" in sql


def test_people_search_sanitizes_query_and_excludes_caller(monkeypatch, as_user):
    captured = {}

    async def fake_db(method, table, params=None, **_kwargs):
        captured.update(params or {})
        return [{"id": VIEWER, "username": "rina", "display_name": "Rina", "avatar_url": None}]

    monkeypatch.setattr(live_api, "_db", fake_db)
    as_user(HOST)
    client = TestClient(app)
    response = client.get("/v1/live/people", params={"q": "ri*na),or(x"})
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["id"] == VIEWER
    assert captured["or"] == "(username.ilike.*rinaorx*,display_name.ilike.*rinaorx*)"
    assert captured["id"] == f"neq.{HOST}"
    assert captured["visibility"] == "eq.public" and captured["account_status"] == "eq.active"
    assert client.get("/v1/live/people", params={"q": "*)"}).status_code == 422
