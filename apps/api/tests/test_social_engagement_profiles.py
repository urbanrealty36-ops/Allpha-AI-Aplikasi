"""Isolated contract tests for Story engagement, public profiles, friends, presence and saved items.

Test-only synthetic identifiers; the database is replaced by in-memory fakes.
"""
from datetime import datetime, timedelta, timezone

from fastapi import Request
from fastapi.testclient import TestClient

from allpha_api import feed_api, social_profiles_api, stories_api
from allpha_api.auth import current_user, optional_current_user
from allpha_api.main import app

client = TestClient(app)
OWNER = "11111111-1111-1111-1111-111111111111"
VIEWER = "22222222-2222-2222-2222-222222222222"
STRANGER = "33333333-3333-3333-3333-333333333333"
STORY_ID = "00000000-0000-0000-0000-0000000000a1"
POST_ID = "00000000-0000-0000-0000-0000000000b1"


def _auth(user_id):
    async def dependency(request: Request):
        request.state.user_id = user_id
        request.state.supabase_access_token = "test-only"
        return {"id": user_id, "email": "isolated@example.invalid"}
    return dependency


def _as(user_id):
    app.dependency_overrides[current_user] = _auth(user_id)
    app.dependency_overrides[optional_current_user] = _auth(user_id)


def _clear():
    app.dependency_overrides.pop(current_user, None)
    app.dependency_overrides.pop(optional_current_user, None)


def _story(visibility="public"):
    now = datetime.now(timezone.utc)
    return {"id": STORY_ID, "owner_id": OWNER, "content_type": "story", "visibility": visibility,
            "status": "published", "moderation_status": "approved", "version": 1,
            "published_at": (now - timedelta(hours=1)).isoformat(), "expires_at": (now + timedelta(hours=5)).isoformat()}


def _story_db(calls, *, visibility="public", profile_visibility="public"):
    async def fake_db(method, table, *, params=None, body=None, prefer=None):
        calls.append((method, table, params, body))
        if table == "content_items":
            return [_story(visibility)]
        if table == "profiles":
            return [{"id": OWNER, "visibility": profile_visibility, "account_status": "active"}]
        if table == "story_reactions" and method == "POST":
            return [{**body}]
        if table == "story_replies" and method == "POST":
            return [{**body, "id": "00000000-0000-0000-0000-0000000000c1"}]
        if table == "notifications" or table == "user_settings":
            return []
        return []
    return fake_db


def _edges_factory(followed=(), hidden=()):
    async def fake_edges(user_id):
        return set(followed), set(hidden)
    return fake_edges


def test_story_engagement_requires_authentication():
    assert client.post(f"/v1/stories/{STORY_ID}/view").status_code == 401
    assert client.put(f"/v1/stories/{STORY_ID}/reaction", json={"reaction": "love"}).status_code == 401
    assert client.post(f"/v1/stories/{STORY_ID}/replies", json={"body": "hi"}).status_code == 401
    assert client.get(f"/v1/stories/{STORY_ID}/activity").status_code == 401


def test_story_reaction_is_upserted_and_notifies_owner(monkeypatch):
    calls = []
    db = _story_db(calls)
    monkeypatch.setattr(stories_api, "_server_db", db)
    monkeypatch.setattr(feed_api, "_server_db", db)
    monkeypatch.setattr(stories_api, "_edges", _edges_factory())
    _as(VIEWER)
    try:
        response = client.put(f"/v1/stories/{STORY_ID}/reaction", json={"reaction": "fire"})
        invalid = client.put(f"/v1/stories/{STORY_ID}/reaction", json={"reaction": "rocket"})
    finally:
        _clear()
    assert response.status_code == 200, response.text
    assert invalid.status_code == 422
    upsert = next(c for c in calls if c[0] == "POST" and c[1] == "story_reactions")
    assert upsert[3]["actor_user_id"] == VIEWER and upsert[3]["reaction"] == "fire"
    note = next(c for c in calls if c[0] == "POST" and c[1] == "notifications")
    assert note[3]["user_id"] == OWNER and note[3]["payload"]["type"] == "story_reaction"


def test_blocked_viewer_cannot_engage_with_story(monkeypatch):
    calls = []
    monkeypatch.setattr(stories_api, "_server_db", _story_db(calls))
    monkeypatch.setattr(stories_api, "_edges", _edges_factory(hidden={"human:" + OWNER}))
    _as(VIEWER)
    try:
        response = client.post(f"/v1/stories/{STORY_ID}/replies", json={"body": "halo"})
    finally:
        _clear()
    assert response.status_code == 404
    assert not any(c[1] == "story_replies" for c in calls)


def test_followers_story_requires_follow(monkeypatch):
    calls = []
    monkeypatch.setattr(stories_api, "_server_db", _story_db(calls, visibility="followers"))
    monkeypatch.setattr(stories_api, "_edges", _edges_factory())
    _as(VIEWER)
    try:
        denied = client.post(f"/v1/stories/{STORY_ID}/view")
    finally:
        _clear()
    assert denied.status_code == 404
    monkeypatch.setattr(stories_api, "_edges", _edges_factory(followed={"human:" + OWNER}))
    _as(VIEWER)
    try:
        allowed = client.post(f"/v1/stories/{STORY_ID}/view")
    finally:
        _clear()
    assert allowed.status_code == 200 and allowed.json()["recorded"] is True
    view = next(c for c in calls if c[0] == "POST" and c[1] == "story_views")
    assert view[3]["viewer_user_id"] == VIEWER


def test_story_activity_is_owner_scoped(monkeypatch):
    calls = []

    async def fake_db(method, table, *, params=None, body=None, prefer=None):
        calls.append((method, table, params))
        if table == "content_items":
            return [] if params.get("owner_id") != f"eq.{OWNER}" else [{"id": STORY_ID, "owner_id": OWNER}]
        if table == "story_views":
            return [{"viewer_user_id": VIEWER, "last_viewed_at": "2026-12-10T00:00:00+00:00"}]
        if table == "story_reactions":
            return [{"actor_user_id": VIEWER, "reaction": "love", "updated_at": "2026-12-10T00:00:00+00:00"}]
        if table == "story_replies":
            return [{"id": "00000000-0000-0000-0000-0000000000c1", "actor_user_id": VIEWER, "body": "keren", "created_at": "2026-12-10T00:00:00+00:00"}]
        if table == "profiles":
            return [{"id": VIEWER, "username": "viewer", "display_name": "Viewer", "account_status": "active"}]
        return []

    monkeypatch.setattr(stories_api, "_server_db", fake_db)
    _as(STRANGER)
    try:
        denied = client.get(f"/v1/stories/{STORY_ID}/activity")
    finally:
        _clear()
    assert denied.status_code == 404
    _as(OWNER)
    try:
        response = client.get(f"/v1/stories/{STORY_ID}/activity")
    finally:
        _clear()
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["view_count"] == 1 and data["reaction_counts"] == {"love": 1}
    assert data["viewers"][0]["reaction"] == "love" and data["replies"][0]["body"] == "keren"


def _profile_db(calls, *, visibility="public", edges=()):
    async def fake_db(method, table, *, params=None, body=None, prefer=None):
        calls.append((method, table, params, body))
        if table == "profiles":
            ids = (params or {}).get("id", "")
            if "username" in (params or {}) or OWNER in ids:
                return [{"id": OWNER, "username": "owner_one", "display_name": "Owner", "avatar_url": "https://example.invalid/a.png",
                         "bio": "bio", "visibility": visibility, "account_status": "active", "created_at": "2026-01-01T00:00:00+00:00"}]
            return []
        if table == "social_edges":
            if "or" in (params or {}):
                return list(edges)
            return []
        if table == "content_items":
            return [{"id": POST_ID, "owner_id": OWNER, "content_type": "post", "visibility": "public", "body": "hi",
                     "status": "published", "moderation_status": "approved", "published_at": "2026-12-01T00:00:00+00:00"}]
        if table in {"user_settings", "user_presence", "agent_ownerships", "ai_agents"}:
            return []
        return []
    return fake_db


def _patch_profile(monkeypatch, db):
    monkeypatch.setattr(social_profiles_api, "_server_db", db)
    monkeypatch.setattr(feed_api, "_server_db", db)


def test_guest_sees_public_profile_with_posts_but_not_private(monkeypatch):
    calls = []
    _patch_profile(monkeypatch, _profile_db(calls))
    response = client.get("/v1/profiles/owner_one")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["profile"]["id"] == OWNER and data["can_view_content"] is True
    assert [p["id"] for p in data["posts"]] == [POST_ID]
    assert data["relationship"] is None and data["presence"] is None

    calls = []
    _patch_profile(monkeypatch, _profile_db(calls, visibility="private"))
    assert client.get("/v1/profiles/owner_one").status_code == 404


def test_private_profile_hides_content_from_non_follower(monkeypatch):
    calls = []
    _patch_profile(monkeypatch, _profile_db(calls, visibility="private"))
    _as(VIEWER)
    try:
        response = client.get(f"/v1/profiles/{OWNER}")
    finally:
        _clear()
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["can_view_content"] is False and data["posts"] == []
    assert data["profile"]["avatar_url"] is None and data["counts"]["posts"] is None
    assert not any(c[1] == "content_items" for c in calls)


def test_profile_blocked_by_target_is_not_found(monkeypatch):
    calls = []
    edge = {"id": "e1", "actor_user_id": OWNER, "target_user_id": VIEWER, "edge_type": "block", "status": "active"}
    _patch_profile(monkeypatch, _profile_db(calls, edges=[edge]))
    _as(VIEWER)
    try:
        response = client.get(f"/v1/profiles/{OWNER}")
    finally:
        _clear()
    assert response.status_code == 404


def test_mutual_follow_is_reported_as_friend(monkeypatch):
    calls = []
    edges = [
        {"id": "e1", "actor_user_id": VIEWER, "target_user_id": OWNER, "edge_type": "follow", "status": "active"},
        {"id": "e2", "actor_user_id": OWNER, "target_user_id": VIEWER, "edge_type": "follow", "status": "active"},
    ]
    _patch_profile(monkeypatch, _profile_db(calls, edges=edges))
    _as(VIEWER)
    try:
        response = client.get(f"/v1/profiles/{OWNER}")
    finally:
        _clear()
    rel = response.json()["relationship"]
    assert rel["is_friend"] is True and rel["following"] == "active" and rel["follows_you"] is True


def test_presence_is_opt_in_and_follow_scoped(monkeypatch):
    calls = []
    fresh = datetime.now(timezone.utc).isoformat()

    async def fake_db(method, table, *, params=None, body=None, prefer=None):
        calls.append((method, table, params, body))
        if table == "user_settings":
            return [{"user_id": OWNER, "privacy_settings": {"show_presence": True}},
                    {"user_id": STRANGER, "privacy_settings": {}}]
        if table == "user_presence":
            return [{"user_id": OWNER, "status": "online", "last_seen_at": fresh}]
        return []

    monkeypatch.setattr(social_profiles_api, "_server_db", fake_db)
    monkeypatch.setattr(social_profiles_api, "_edges", _edges_factory(followed={"human:" + OWNER, "human:" + STRANGER}))
    _as(VIEWER)
    try:
        response = client.get("/v1/presence", params={"user_ids": f"{OWNER},{STRANGER}"})
        beat = client.post("/v1/presence/heartbeat", json={"status": "away", "surface": "native"})
        forged = client.post("/v1/presence/heartbeat", json={"status": "online", "user_id": OWNER})
    finally:
        _clear()
    assert response.status_code == 200, response.text
    assert response.json()["items"] == {OWNER: {"status": "online", "last_seen_at": fresh}}
    assert beat.status_code == 200
    upsert = next(c for c in calls if c[0] == "POST" and c[1] == "user_presence")
    assert upsert[3]["user_id"] == VIEWER and upsert[3]["status"] == "away"
    assert forged.status_code == 422


def test_saved_collection_drops_items_from_blocked_creators(monkeypatch):
    async def fake_db(method, table, *, params=None, body=None, prefer=None):
        if table == "content_saves" and params.get("actor_user_id") == f"eq.{VIEWER}":
            return [{"content_id": POST_ID, "created_at": "2026-12-09T00:00:00+00:00"}]
        if table == "content_items":
            return [{"id": POST_ID, "owner_id": OWNER, "content_type": "post", "visibility": "public",
                     "status": "published", "moderation_status": "approved"}]
        if table == "profiles":
            return [{"id": OWNER, "username": "owner_one", "visibility": "public", "account_status": "active"}]
        return []

    monkeypatch.setattr(feed_api, "_server_db", fake_db)

    async def no_shares(ids):
        return {}, {}, {}
    monkeypatch.setattr(feed_api, "_agent_share_metadata", no_shares)
    monkeypatch.setattr(feed_api, "_edges", _edges_factory())
    _as(VIEWER)
    try:
        visible = client.get("/v1/feed/saved")
    finally:
        _clear()
    assert visible.status_code == 200, visible.text
    assert [i["id"] for i in visible.json()["items"]] == [POST_ID]
    monkeypatch.setattr(feed_api, "_edges", _edges_factory(hidden={"human:" + OWNER}))
    _as(VIEWER)
    try:
        hidden = client.get("/v1/feed/saved")
    finally:
        _clear()
    assert hidden.json()["items"] == []
