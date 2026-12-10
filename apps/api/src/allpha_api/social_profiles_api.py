"""ENG-P02/P04/P18 public social profiles, friendship (mutual follow) and privacy-aware presence.

Business truth stays in the canonical tables: ``profiles``, ``social_edges`` (via the existing
graph RPCs), ``content_items`` and the new service-only ``user_presence`` table. Every read
re-applies account status, profile visibility, follow state and reciprocal blocks server-side.
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict

from allpha_api.auth import current_user, optional_current_user
from allpha_api.content_api import _server_db
from allpha_api.feed_api import FIELDS, _edges, _profiles_for, hydrate_feed_rows

router = APIRouter(tags=["social-profiles"])

ONLINE_WINDOW = timedelta(seconds=90)
USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,30}$")
_NOT_FOUND = {"code": "PUBLIC_PROFILE_NOT_FOUND", "message": "Akun tidak ditemukan."}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


async def _resolve_profile(ref: str) -> dict[str, Any]:
    ref = ref.strip().lstrip("@")
    params = {"select": "id,username,display_name,avatar_url,bio,visibility,account_status,created_at", "limit": "1"}
    try:
        params["id"] = f"eq.{uuid.UUID(ref)}"
    except ValueError:
        if not USERNAME_RE.fullmatch(ref):
            raise HTTPException(404, detail=_NOT_FOUND)
        params["username"] = f"ilike.{ref}"
    rows = await _server_db("GET", "profiles", params=params)
    profile = rows[0] if rows else None
    if (
        not profile
        or profile.get("visibility") not in {"public", "private"}
        or profile.get("account_status", "active") != "active"
    ):
        raise HTTPException(404, detail=_NOT_FOUND)
    return profile


async def _human_edges_between(viewer: str, target: str) -> dict[str, Any]:
    """Return Human-to-Human follow/block/mute state in both directions."""
    rows = await _server_db("GET", "social_edges", params={
        "select": "id,actor_user_id,target_user_id,edge_type,status",
        "or": f"(and(actor_user_id.eq.{viewer},target_user_id.eq.{target}),and(actor_user_id.eq.{target},target_user_id.eq.{viewer}))",
        "actor_node_type": "eq.human", "target_node_type": "eq.human",
        "actor_agent_id": "is.null", "target_agent_id": "is.null",
        "edge_type": "in.(follow,block,mute)", "status": "in.(active,requested)", "limit": "20",
    }) or []
    state: dict[str, Any] = {"following": None, "follows_you": False, "blocked": False, "blocked_by": False, "muted": False}
    for row in rows:
        outgoing = str(row.get("actor_user_id")) == viewer
        edge, status = row.get("edge_type"), row.get("status")
        if edge == "follow":
            if outgoing:
                state["following"] = status
                state["follow_edge_id"] = str(row.get("id"))
            elif status == "active":
                state["follows_you"] = True
        elif edge == "block" and status == "active":
            state["blocked" if outgoing else "blocked_by"] = True
        elif edge == "mute" and status == "active" and outgoing:
            state["muted"] = True
    state["is_friend"] = state["following"] == "active" and state["follows_you"]
    return state


async def _follow_ids(user_id: str, direction: Literal["followers", "following"], limit: int = 5000) -> list[str]:
    column, other = ("target_user_id", "actor_user_id") if direction == "followers" else ("actor_user_id", "target_user_id")
    rows = await _server_db("GET", "social_edges", params={
        "select": other, column: f"eq.{user_id}",
        "actor_node_type": "eq.human", "target_node_type": "eq.human",
        "actor_agent_id": "is.null", "target_agent_id": "is.null",
        "edge_type": "eq.follow", "status": "eq.active",
        "order": "created_at.desc", "limit": str(limit),
    }) or []
    return [str(row.get(other)) for row in rows if row.get(other)]


async def _privacy_for(user_ids: list[str]) -> dict[str, dict[str, Any]]:
    if not user_ids:
        return {}
    rows = await _server_db("GET", "user_settings", params={
        "select": "user_id,privacy_settings", "user_id": f"in.({','.join(user_ids)})", "limit": str(len(user_ids)),
    }) or []
    return {str(r["user_id"]): (r.get("privacy_settings") if isinstance(r.get("privacy_settings"), dict) else {}) for r in rows}


def _presence_view(row: dict[str, Any] | None) -> dict[str, Any]:
    if not row:
        return {"status": "offline", "last_seen_at": None}
    seen = _parse_ts(row.get("last_seen_at"))
    fresh = bool(seen and _now() - seen <= ONLINE_WINDOW)
    status = row.get("status") if fresh and row.get("status") in {"online", "away"} else "offline"
    return {"status": status, "last_seen_at": row.get("last_seen_at")}


def _account_card(profile: dict[str, Any], *, full: bool) -> dict[str, Any]:
    return {
        "id": str(profile["id"]),
        "username": profile.get("username"),
        "display_name": profile.get("display_name") or profile.get("username"),
        "avatar_url": profile.get("avatar_url") if full else None,
        "bio": (profile.get("bio") or "") if full else "",
        "visibility": profile.get("visibility"),
        "is_ai": False,
    }


@router.get("/v1/profiles/{ref}")
async def get_public_profile(
    ref: str,
    posts_limit: int = Query(default=24, ge=0, le=60),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Public Human profile with relationship state, counts, owned public Agents and visible posts."""
    profile = await _resolve_profile(ref)
    target = str(profile["id"])
    viewer = str(user["id"]) if user else None
    is_self = viewer == target
    relationship: dict[str, Any] | None = None
    if viewer and not is_self:
        relationship = await _human_edges_between(viewer, target)
        if relationship["blocked_by"]:
            raise HTTPException(404, detail=_NOT_FOUND)
    elif profile.get("visibility") != "public" and not is_self:
        # Guests never see private profiles.
        raise HTTPException(404, detail=_NOT_FOUND)

    following_active = bool(relationship and relationship["following"] == "active")
    blocked = bool(relationship and relationship["blocked"])
    can_view_content = not blocked and (is_self or profile.get("visibility") == "public" or following_active)
    full_card = is_self or profile.get("visibility") == "public" or following_active

    followers = await _follow_ids(target, "followers")
    following = await _follow_ids(target, "following")
    post_rows: list[dict[str, Any]] = []
    if can_view_content:
        visibility = "in.(public,followers,private)" if is_self else ("in.(public,followers)" if following_active else "eq.public")
        post_rows = await _server_db("GET", "content_items", params={
            "select": FIELDS, "owner_id": f"eq.{target}", "content_type": "not.eq.story",
            "status": "eq.published", "moderation_status": "eq.approved", "visibility": visibility,
            "published_at": f"lte.{_now().isoformat()}",
            "order": "published_at.desc,id.desc", "limit": "500",
        }) or []
    posts = await hydrate_feed_rows(post_rows[:posts_limit], viewer) if posts_limit and post_rows else []

    agents: list[dict[str, Any]] = []
    if can_view_content:
        ownerships = await _server_db("GET", "agent_ownerships", params={
            "select": "agent_id", "owner_user_id": f"eq.{target}", "ownership_role": "eq.owner",
            "status": "eq.active", "limit": "100",
        }) or []
        agent_ids = sorted({str(r["agent_id"]) for r in ownerships if r.get("agent_id")})
        if agent_ids:
            agent_rows = await _server_db("GET", "ai_agents", params={
                "select": "id,handle,display_name,avatar_url,description,disclosure",
                "id": f"in.({','.join(agent_ids)})", "status": "eq.active", "visibility": "eq.public",
                "order": "display_name.asc", "limit": "100",
            }) or []
            agents = [{**a, "id": str(a["id"]), "is_ai": True} for a in agent_rows]

    presence = None
    if viewer and (is_self or (relationship and not blocked and (relationship["is_friend"] or following_active))):
        privacy = (await _privacy_for([target])).get(target, {})
        if is_self or privacy.get("show_presence") is True:
            rows = await _server_db("GET", "user_presence", params={
                "select": "user_id,status,last_seen_at", "user_id": f"eq.{target}", "limit": "1",
            }) or []
            presence = _presence_view(rows[0] if rows else None)

    return {
        "profile": {**_account_card(profile, full=full_card), "created_at": profile.get("created_at") if full_card else None},
        "is_self": is_self,
        "relationship": relationship,
        "can_view_content": can_view_content,
        "counts": {"followers": len(followers), "following": len(following), "posts": len(post_rows) if can_view_content else None},
        "presence": presence,
        "agents": agents,
        "posts": posts,
        "contract_version": 1,
    }


@router.get("/v1/profiles/{ref}/connections")
async def list_profile_connections(
    ref: str,
    direction: Literal["followers", "following"] = "followers",
    limit: int = Query(default=50, ge=1, le=100),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    profile = await _resolve_profile(ref)
    target = str(profile["id"])
    viewer = str(user["id"]) if user else None
    if viewer != target:
        if viewer:
            relationship = await _human_edges_between(viewer, target)
            if relationship["blocked_by"] or relationship["blocked"]:
                raise HTTPException(404, detail=_NOT_FOUND)
            allowed = profile.get("visibility") == "public" or relationship["following"] == "active"
        else:
            allowed = profile.get("visibility") == "public"
        if not allowed:
            raise HTTPException(403, detail={"code": "PROFILE_CONNECTIONS_PRIVATE", "message": "Daftar koneksi akun privat hanya untuk pengikut."})
    ids = await _follow_ids(target, direction, limit=500)
    hidden: set[str] = set()
    if viewer:
        _, hidden = await _edges(viewer)
    profiles = await _profiles_for(set(ids))
    items = []
    for uid in ids:
        p = profiles.get(uid)
        if not p or p.get("account_status", "active") != "active" or p.get("visibility") not in {"public", "private"}:
            continue
        if "human:" + uid in hidden:
            continue
        items.append(_account_card(p, full=p.get("visibility") == "public" or uid == viewer))
        if len(items) >= limit:
            break
    return {"items": items, "count": len(items), "direction": direction}


@router.get("/v1/social/friends")
async def list_my_friends(
    limit: int = Query(default=100, ge=1, le=200),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Friends are mutual active Human follows; no separate friendship registry exists."""
    viewer = str(user["id"])
    following = await _follow_ids(viewer, "following")
    followers = set(await _follow_ids(viewer, "followers"))
    mutual = [uid for uid in following if uid in followers]
    _, hidden = await _edges(viewer)
    profiles = await _profiles_for(set(mutual))
    privacy = await _privacy_for(mutual)
    presence_rows = await _server_db("GET", "user_presence", params={
        "select": "user_id,status,last_seen_at", "user_id": f"in.({','.join(mutual)})", "limit": str(len(mutual)),
    }) if mutual else []
    presence_by_id = {str(r["user_id"]): r for r in (presence_rows or [])}
    items = []
    for uid in mutual:
        p = profiles.get(uid)
        if not p or p.get("account_status", "active") != "active" or "human:" + uid in hidden:
            continue
        card = _account_card(p, full=True)
        card["presence"] = _presence_view(presence_by_id.get(uid)) if privacy.get(uid, {}).get("show_presence") is True else None
        items.append(card)
        if len(items) >= limit:
            break
    return {"items": items, "count": len(items), "source": "mutual_follow"}


class PresenceHeartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["online", "away"] = "online"
    surface: Literal["web", "native"] = "web"


@router.post("/v1/presence/heartbeat")
async def presence_heartbeat(payload: PresenceHeartbeat, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    now = _now().isoformat()
    await _server_db("POST", "user_presence", params={"on_conflict": "user_id"}, body={
        "user_id": str(user["id"]), "status": payload.status, "surface": payload.surface,
        "last_seen_at": now, "updated_at": now,
    }, prefer="resolution=merge-duplicates,return=minimal")
    return {"status": payload.status, "last_seen_at": now, "next_heartbeat_seconds": 45}


@router.post("/v1/presence/offline")
async def presence_offline(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    now = _now().isoformat()
    await _server_db("PATCH", "user_presence", params={"user_id": f"eq.{user['id']}"},
                     body={"status": "offline", "updated_at": now}, prefer="return=minimal")
    return {"status": "offline"}


@router.get("/v1/presence")
async def get_presence(
    user_ids: str = Query(min_length=1, max_length=4000),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Presence for accounts the viewer follows (or self) that opted in with show_presence."""
    viewer = str(user["id"])
    try:
        requested = sorted({str(uuid.UUID(part.strip())) for part in user_ids.split(",") if part.strip()})
    except ValueError as exc:
        raise HTTPException(422, detail={"code": "PRESENCE_IDS_INVALID", "message": "Daftar akun tidak valid."}) from exc
    if len(requested) > 100:
        raise HTTPException(422, detail={"code": "PRESENCE_IDS_TOO_MANY", "message": "Maksimal 100 akun per permintaan."})
    followed, hidden = await _edges(viewer)
    others = [uid for uid in requested if uid != viewer and "human:" + uid in followed and "human:" + uid not in hidden]
    privacy = await _privacy_for(others)
    allowed = [uid for uid in others if privacy.get(uid, {}).get("show_presence") is True]
    if viewer in requested:
        allowed.append(viewer)
    rows = await _server_db("GET", "user_presence", params={
        "select": "user_id,status,last_seen_at", "user_id": f"in.({','.join(allowed)})", "limit": str(len(allowed)),
    }) if allowed else []
    by_id = {str(r["user_id"]): r for r in (rows or [])}
    return {"items": {uid: _presence_view(by_id.get(uid)) for uid in allowed}, "online_window_seconds": int(ONLINE_WINDOW.total_seconds())}
