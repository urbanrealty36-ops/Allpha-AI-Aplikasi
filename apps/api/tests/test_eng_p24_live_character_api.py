import uuid

from fastapi.testclient import TestClient

from allpha_api import live_character_api as api
from allpha_api.auth import current_user
from allpha_api.main import app

OWNER = "11111111-1111-4111-8111-111111111111"
OTHER = "99999999-9999-4999-8999-999999999999"
AGENT = "22222222-2222-4222-8222-222222222222"
ASSET = "33333333-3333-4333-8333-333333333333"
SESSION = "44444444-4444-4444-8444-444444444444"

PREVIEW_ASSET = {
    "asset_id": ASSET, "version": 1, "asset_key": "glb-x", "display_name": "Knight", "category": "agent-character",
    "sha256": "a" * 64, "byte_size": 1000, "storage_bucket": "allpha-spatial-assets", "storage_path": "test-only/x.glb",
    "status": "test_only", "moderation_status": "pending", "license_evidence_status": "unverified",
    "internal_preview_enabled": True, "capabilities": {"glb_container": "valid"},
}


def _session(**overrides):
    row = {"id": SESSION, "owner_user_id": OWNER, "agent_id": AGENT, "asset_id": ASSET, "asset_version": 1,
           "title": "Demo", "visibility": "private", "status": "live", "state_version": 2,
           "character_state": {"position": [0, 0, 0], "rotation_y": 0}, "bounds_half_extent_m": 8,
           "event_seq": 3}
    row.update(overrides)
    return row


def _client(user_id):
    app.dependency_overrides[current_user] = lambda: {"id": user_id}
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.pop(current_user, None)


def _fake_db(rows_by_table):
    async def fake(method, table, *, params=None, body=None, prefer=None):
        if method == "GET":
            return rows_by_table.get(table, [])
        raise AssertionError(("unexpected write", method, table, body))
    return fake


def test_public_session_requires_rights_verified_asset(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({
        "live_character_sessions": [], "agent_ownerships": [{"agent_id": AGENT}],
        "ai_agents": [{"id": AGENT, "status": "active", "visibility": "public"}],
        "spatial_asset_versions": [PREVIEW_ASSET],
    }))
    response = _client(OWNER).post("/v1/live-characters/sessions", json={
        "agent_id": AGENT, "asset_id": ASSET, "asset_version": 1, "title": "Demo",
        "visibility": "public", "idempotency_key": "create-0001"})
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "LIVE_CHARACTER_ASSET_NOT_PUBLIC"


def test_create_requires_owned_agent(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({"live_character_sessions": [], "agent_ownerships": []}))
    response = _client(OTHER).post("/v1/live-characters/sessions", json={
        "agent_id": AGENT, "asset_id": ASSET, "asset_version": 1, "title": "Demo", "idempotency_key": "create-0002"})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "LIVE_CHARACTER_AGENT_NOT_FOUND"


def test_private_session_is_invisible_to_non_owner(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({"live_character_sessions": [_session()], "live_character_participants": []}))
    response = _client(OTHER).get(f"/v1/live-characters/sessions/{SESSION}")
    assert response.status_code == 404


def test_only_host_moves_character_and_bounds_are_enforced(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({
        "live_character_sessions": [_session(visibility="public")],
        "live_character_participants": [{"session_id": SESSION, "user_id": OTHER, "role": "viewer", "left_at": None}],
    }))
    viewer = _client(OTHER).post(f"/v1/live-characters/sessions/{SESSION}/character/move",
                                 json={"target": [1, 1], "client_event_id": "move-0001"})
    assert viewer.status_code == 403
    out = _client(OWNER).post(f"/v1/live-characters/sessions/{SESSION}/character/move",
                              json={"target": [50, 0], "client_event_id": "move-0002"})
    assert out.status_code == 422
    assert out.json()["error"]["code"] == "LIVE_CHARACTER_POSITION_OUT_OF_BOUNDS"


def test_host_move_goes_through_atomic_writer(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({
        "live_character_sessions": [_session()],
        "live_character_participants": [{"session_id": SESSION, "user_id": OWNER, "role": "host", "left_at": None}],
    }))
    captured = {}

    async def fake_apply(session_id, **kwargs):
        captured.update(kwargs)
        return {"duplicate": False, "session": _session(state_version=3), "event": {"id": str(uuid.uuid4()), "seq": 4}}

    monkeypatch.setattr(api, "_apply", fake_apply)
    response = _client(OWNER).post(f"/v1/live-characters/sessions/{SESSION}/character/move",
                                   json={"target": [3, 4], "client_event_id": "move-0003", "expected_state_version": 2})
    assert response.status_code == 200, response.text
    assert captured["event_type"] == "character.move"
    assert captured["state_patch"]["position"] == [3, 0, 4]
    assert captured["expected_state_version"] == 2


def test_chat_reply_is_generated_through_agent_runtime(monkeypatch):
    monkeypatch.setattr(api, "_db", _fake_db({
        "live_character_sessions": [_session()],
        "live_character_participants": [{"session_id": SESSION, "user_id": OWNER, "role": "host", "left_at": None}],
    }))
    applied = []

    async def fake_apply(session_id, **kwargs):
        applied.append(kwargs)
        return {"duplicate": False, "session": _session(), "event": {"id": str(uuid.uuid4()), "seq": len(applied) + 3}}

    async def fake_generate(request, *, session, requester_id, chat_event_id, body):
        assert requester_id == OWNER and body == "Halo"
        return {"status": "generated", "trace_id": "t1", "usage": {"input_tokens": 5, "output_tokens": 7},
                "intent": api._parse_character_output('{"speak":"Hai!","expression":"happy","gesture":"wave"}')}

    monkeypatch.setattr(api, "_apply", fake_apply)
    monkeypatch.setattr(api, "_generate_reply", fake_generate)
    response = _client(OWNER).post(f"/v1/live-characters/sessions/{SESSION}/chat",
                                   json={"body": "Halo", "client_event_id": "chat-0001"})
    assert response.status_code == 201, response.text
    assert response.json()["character_reply"]["status"] == "sent"
    assert [a["event_type"] for a in applied] == ["chat.message", "character.reply"]
    assert applied[1]["actor_type"] == "agent"
    assert applied[1]["state_patch"] == {"expression": "happy", "gesture": "wave", "gaze": "speaker"}


def test_character_output_is_restricted_to_semantic_vocabulary():
    parsed = api._parse_character_output('{"speak":"x","expression":"evil()","gesture":"<script>"}')
    assert parsed == {"speak": "x", "expression": "neutral", "gesture": "none"}
    plain = api._parse_character_output("Halo saja")
    assert plain["speak"] == "Halo saja" and plain["gesture"] == "none"


def test_declared_capabilities_never_claim_lip_sync_without_visemes():
    caps = api._declared_capabilities(PREVIEW_ASSET)
    assert caps["lip_sync_supported"] is False
    assert caps["skeletal_rig"] == "not_declared"


def test_admin_terminate_requires_operator_scope():
    response = _client(OWNER).post(f"/v1/admin/live-characters/sessions/{SESSION}/terminate", json={"reason": "melanggar kebijakan"})
    assert response.status_code in (401, 403, 503)
