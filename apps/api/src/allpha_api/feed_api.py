"""ENG-P14 social feed, interactions and user controls."""
from __future__ import annotations
import asyncio
import base64, hashlib, hmac, json, os, re, uuid
from datetime import datetime, timezone
from typing import Any, Literal
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from allpha_api.auth import current_user, optional_current_user, service_db_request
from allpha_api.content_api import _server_db, _media_preview_projection
from allpha_api.operator_security import require_operator_scope, write_operator_audit
from allpha_api.recommendation_engine import (FEED_RANKING_VERSION, expand_interest_weights, matched_signal_affinity, policy_from_rows, score_content_candidate, optional_scoring_rows)

router = APIRouter(tags=["social-feed"])
FIELDS = "id,owner_id,ai_agent_id,content_type,body,visibility,status,moderation_status,version,provenance,created_at,updated_at,published_at"
MEDIA_FIELDS = "id,content_id,owner_id,bucket_id,storage_path,filename,media_type,size_bytes,sha256,status,scan_status,processed_at,derivatives,created_at,provider_asset_id,provider_public_id"

def _public_media_ready(row: dict[str, Any]) -> bool:
    derivatives = row.get("derivatives")
    return (
        row.get("status") == "ready"
        and row.get("scan_status") == "clean"
        and bool(row.get("processed_at"))
        and isinstance(derivatives, list)
        and bool(derivatives)
    )

CANDIDATES = 1000

class ReactionWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reaction: Literal["like"] = "like"

class CommentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=2000)
    parent_comment_id: uuid.UUID | None = None

class ReportCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Literal["spam", "harassment", "privacy", "misinformation", "other"]
    details: str | None = Field(default=None, max_length=1000)

class ShareCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    share_target: Literal["copy_link", "native_share", "external", "repost", "quote"] = "copy_link"
    quote_body: str | None = Field(default=None, min_length=1, max_length=2000)

class ImpressionWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    impression_key: str = Field(min_length=12, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$")
    event_type: Literal["impression", "view"] = "impression"
    feed_mode: Literal["for_you", "following", "recent", "reels"] = "for_you"
    position: int = Field(ge=0, lt=1000)
    ranking_version: str = Field(default="feed-rank-v2", min_length=1, max_length=80)


class FeedbackWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    feedback_type: Literal["not_interested", "hide_creator"]


class PreferencesWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    personalization_enabled: bool
    ranking_mode: Literal["for_you", "recent"]

class ReportReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["dismiss", "hide_content"]
    reason: str = Field(min_length=8, max_length=500)

def _now() -> datetime:
    return datetime.now(timezone.utc)

def _cursor_secret() -> bytes:
    secret = os.getenv("ALLPHA_FEED_CURSOR_SECRET") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_SECRET_KEY")
    if not secret:
        raise HTTPException(503, detail={"code": "FEED_CURSOR_NOT_CONFIGURED", "message": "Penandatangan cursor Feed belum dikonfigurasi di server."})
    return secret.encode()


def _cursor_encode(snapshot_id: str, offset: int, viewer_id: str | None, mode: str, author_type: str, expires_at: datetime) -> str:
    payload = {"v": 2, "snapshot": snapshot_id, "offset": offset,
               "viewer": viewer_id or "guest", "mode": mode, "author_type": author_type,
               "exp": int(expires_at.timestamp())}
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    signature = hmac.new(_cursor_secret(), raw, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=") + "." + base64.urlsafe_b64encode(signature).decode().rstrip("=")


def _cursor_decode(cursor: str | None, viewer_id: str | None, mode: str, author_type: str) -> tuple[str | None, int]:
    if not cursor:
        return None, 0
    try:
        encoded, signed = cursor.split(".", 1)
        raw = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
        signature = base64.urlsafe_b64decode(signed + "=" * (-len(signed) % 4))
        expected = hmac.new(_cursor_secret(), raw, hashlib.sha256).digest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError("signature")
        data = json.loads(raw)
        expected_viewer = viewer_id or "guest"
        offset = data["offset"]
        if (data.get("v") != 2 or data.get("viewer") != expected_viewer
                or data.get("mode") != mode or data.get("author_type") != author_type
                or not isinstance(offset, int) or isinstance(offset, bool) or offset < 0
                or int(data.get("exp", 0)) <= int(_now().timestamp())):
            raise ValueError("scope")
        return str(uuid.UUID(data["snapshot"])), offset
    except (ValueError, TypeError, KeyError, json.JSONDecodeError, base64.binascii.Error) as exc:
        raise HTTPException(422, detail={"code": "FEED_CURSOR_INVALID", "message": "Cursor Feed tidak valid atau sudah kedaluwarsa; muat ulang Feed."}) from exc

async def _visible_content(content_id: uuid.UUID, viewer_id: str) -> dict[str, Any]:
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "id": f"eq.{content_id}", "status": "eq.published",
        "moderation_status": "eq.approved", "visibility": "in.(public,followers)", "limit": "1",
    })
    if not rows:
        raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
    item = rows[0]
    followed, hidden = await _edges(viewer_id)
    owner_id = str(item.get("owner_id"))
    creator_key = _creator_node_key(item)
    if creator_key in hidden:
        raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
    owner_profile = (await _profiles_for({owner_id})).get(owner_id)
    if not owner_profile or owner_profile.get("account_status", "active") != "active":
        raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
    if item.get("ai_agent_id"):
        agent = await _agent_for_attributed_content(item)
        if not agent or (agent.get("visibility") != "public" and creator_key not in followed and owner_id != viewer_id):
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
        if item.get("visibility") == "followers" and creator_key not in followed and owner_id != viewer_id:
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
    else:
        if (item.get("visibility") == "followers" and creator_key not in followed and owner_id != viewer_id) or (
            owner_profile.get("visibility") != "public" and creator_key not in followed and owner_id != viewer_id
        ):
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten tidak ditemukan atau tidak dapat diakses."})
    return item

async def _agent_for_attributed_content(item: dict[str, Any]) -> dict[str, Any] | None:
    agent_id = item.get("ai_agent_id")
    if not agent_id:
        return None
    owner_id = str(item.get("owner_id") or "")
    agents = await _server_db("GET", "ai_agents", params={
        "select": "id,handle,display_name,avatar_url,description,disclosure,status,visibility",
        "id": f"eq.{agent_id}", "status": "eq.active", "limit": "1",
    })
    if not agents:
        return None
    ownerships = await _server_db("GET", "agent_ownerships", params={
        "select": "agent_id,owner_user_id,ownership_role,status", "agent_id": f"eq.{agent_id}",
        "owner_user_id": f"eq.{owner_id}", "ownership_role": "eq.owner", "status": "eq.active", "limit": "1",
    })
    if not ownerships:
        return None
    agent = agents[0]
    return {key: agent.get(key) for key in ("id", "handle", "display_name", "avatar_url", "description", "disclosure")}


async def _agent_share_metadata(content_ids: list[str]) -> tuple[dict[str, int], dict[str, int], dict[str, list[dict[str, Any]]]]:
    """Return observed share counts and verified public Agent repost attribution."""
    ids = sorted(set(content_ids))
    if not ids:
        return {}, {}, {}
    attribution_enabled = os.getenv("ALLPHA_AGENT_SOCIAL_ACTION_DISPATCH_ENABLED", "false").lower() == "true"
    fields = "content_id,share_target" if not attribution_enabled else (
        "id,content_id,actor_user_id,actor_agent_id,agent_disclosure_snapshot,created_at,quote_body,share_target"
    )
    shares = await _server_db("GET", "content_shares", params={
        "select": fields, "content_id": f"in.({','.join(ids)})",
        "order": "created_at.desc", "limit": "5000",
    })
    counts: dict[str, int] = {}
    repost_counts: dict[str, int] = {}
    for share in shares or []:
        content_id = str(share.get("content_id") or "")
        if content_id:
            counts[content_id] = counts.get(content_id, 0) + 1
            if share.get("share_target") in {"repost", "quote"}:
                repost_counts[content_id] = repost_counts.get(content_id, 0) + 1
    if not attribution_enabled:
        return counts, repost_counts, {}

    candidates = [
        share for share in (shares or [])
        if share.get("actor_agent_id") and share.get("share_target") in {"repost", "quote"}
    ]
    agent_ids = sorted({str(share["actor_agent_id"]) for share in candidates})
    owner_ids = {str(share.get("actor_user_id")) for share in candidates if share.get("actor_user_id")}
    if not agent_ids or not owner_ids:
        return counts, repost_counts, {}
    agent_rows, ownership_rows, owner_profiles = await asyncio.gather(
        _server_db("GET", "ai_agents", params={
            "select": "id,handle,display_name,avatar_url,description,disclosure,status,visibility",
            "id": f"in.({','.join(agent_ids)})", "status": "eq.active",
            "visibility": "eq.public", "limit": str(min(1000, len(agent_ids))),
        }),
        _server_db("GET", "agent_ownerships", params={
            "select": "agent_id,owner_user_id,ownership_role,status",
            "agent_id": f"in.({','.join(agent_ids)})", "owner_user_id": f"in.({','.join(sorted(owner_ids))})",
            "ownership_role": "eq.owner", "status": "eq.active", "limit": "2000",
        }),
        _profiles_for(owner_ids),
    )
    agents = {str(row["id"]): row for row in (agent_rows or [])}
    active_owners = {
        (str(row.get("agent_id")), str(row.get("owner_user_id")))
        for row in (ownership_rows or [])
    }
    by_content: dict[str, list[dict[str, Any]]] = {}
    for share in candidates:
        agent_id = str(share.get("actor_agent_id"))
        owner_id = str(share.get("actor_user_id"))
        agent = agents.get(agent_id)
        owner_profile = owner_profiles.get(owner_id)
        if (not agent or (agent_id, owner_id) not in active_owners
                or not owner_profile or owner_profile.get("account_status") != "active"):
            continue
        content_id = str(share.get("content_id"))
        by_content.setdefault(content_id, []).append({
            "id": str(share.get("id")), "created_at": share.get("created_at"),
            "quote_body": share.get("quote_body"),
            "agent": {key: agent.get(key) for key in
                      ("id", "handle", "display_name", "avatar_url", "description", "disclosure")},
            "disclosure": share.get("agent_disclosure_snapshot") or agent.get("disclosure"),
        })
    return counts, repost_counts, by_content


def _graph_node_key(node_type: str | None, user_id: str | None, agent_id: str | None) -> str:
    if node_type == "agent" and agent_id:
        return "agent:" + str(agent_id)
    return "human:" + str(user_id or "")


def _creator_node_key(item: dict[str, Any]) -> str:
    return _graph_node_key("agent" if item.get("ai_agent_id") else "human",
                           str(item.get("owner_id") or ""),
                           str(item.get("ai_agent_id") or "") if item.get("ai_agent_id") else None)


async def _edges(user_id: str) -> tuple[set[str], set[str]]:
    # Only edges whose endpoint is the viewer's Human node affect the Human feed.
    # Agent-owned relationships remain independent even when the same Human owns
    # both identities; the owner context is never treated as the Agent node.
    outgoing = await _server_db("GET", "social_edges", params={
        "select": "target_user_id,target_node_type,target_agent_id,edge_type,status",
        "actor_user_id": f"eq.{user_id}", "actor_node_type": "eq.human",
        "edge_type": "in.(follow,block,mute)", "status": "eq.active", "limit": "1000",
    })
    incoming_blocks = await _server_db("GET", "social_edges", params={
        "select": "actor_user_id,actor_node_type,actor_agent_id,status",
        "target_user_id": f"eq.{user_id}", "target_node_type": "eq.human",
        "edge_type": "eq.block", "status": "eq.active", "limit": "500",
    })
    followed = {
        _graph_node_key(x.get("target_node_type"), str(x.get("target_user_id") or ""),
                        str(x.get("target_agent_id") or "") if x.get("target_agent_id") else None)
        for x in (outgoing or []) if x.get("edge_type") == "follow" and x.get("status") == "active"
    }
    hidden = {
        _graph_node_key(x.get("target_node_type"), str(x.get("target_user_id") or ""),
                        str(x.get("target_agent_id") or "") if x.get("target_agent_id") else None)
        for x in (outgoing or [])
        if x.get("edge_type") in {"block", "mute"} and x.get("status") == "active"
    }
    hidden.update(
        _graph_node_key(x.get("actor_node_type"), str(x.get("actor_user_id") or ""),
                        str(x.get("actor_agent_id") or "") if x.get("actor_agent_id") else None)
        for x in (incoming_blocks or []) if x.get("status") == "active"
    )
    return followed, hidden

async def _profiles_for(user_ids: set[str]) -> dict[str, dict[str, Any]]:
    ids = sorted(value for value in user_ids if value)
    if not ids:
        return {}
    rows = await _server_db("GET", "profiles", params={
        "select": "id,username,display_name,avatar_url,bio,visibility,account_status",
        "id": f"in.({','.join(ids)})", "limit": str(min(1000, len(ids))),
    })
    return {str(row.get("id")): row for row in (rows or [])}


async def _filter_social_visibility(
    rows: list[dict[str, Any]],
    viewer_id: str | None,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Apply Human/Agent relationship, owner lifecycle and independent profile visibility."""
    owner_ids = {str(row.get("owner_id") or "") for row in rows if row.get("owner_id")}
    profiles = await _profiles_for(owner_ids)
    agent_ids = {str(row.get("ai_agent_id")) for row in rows if row.get("ai_agent_id")}
    agents: dict[str, dict[str, Any]] = {}
    active_owner_pairs: set[tuple[str, str]] = set()
    if agent_ids:
        agent_rows = await _server_db("GET", "ai_agents", params={
            "select": "id,created_by,visibility,status,handle,display_name,avatar_url,description",
            "id": "in.(" + ",".join(sorted(agent_ids)) + ")", "status": "eq.active",
            "limit": str(min(1000, len(agent_ids))),
        })
        agents = {str(row["id"]): row for row in (agent_rows or [])}
        owner_rows = await _server_db("GET", "agent_ownerships", params={
            "select": "agent_id,owner_user_id", "agent_id": "in.(" + ",".join(sorted(agent_ids)) + ")",
            "ownership_role": "eq.owner", "status": "eq.active", "limit": str(min(2000, len(agent_ids) * 2)),
        })
        active_owner_pairs = {(str(row.get("agent_id")), str(row.get("owner_user_id"))) for row in (owner_rows or [])}
    followed, hidden = await _edges(viewer_id) if viewer_id else (set(), set())
    visible: list[dict[str, Any]] = []
    for row in rows:
        owner_id = str(row.get("owner_id") or "")
        profile = profiles.get(owner_id)
        if not profile or profile.get("account_status", "active") != "active":
            continue
        key = _creator_node_key(row)
        if key in hidden:
            continue
        is_owner = bool(viewer_id and owner_id == viewer_id)
        is_followed = key in followed
        if row.get("ai_agent_id"):
            agent_id = str(row.get("ai_agent_id"))
            agent = agents.get(agent_id)
            if not agent or (agent_id, owner_id) not in active_owner_pairs:
                continue
            if agent.get("visibility") != "public" and not is_followed and not is_owner:
                continue
            if row.get("visibility") == "followers" and not is_followed and not is_owner:
                continue
        else:
            if row.get("visibility") == "followers" and not is_followed and not is_owner:
                continue
            if row.get("visibility") == "public" and profile.get("visibility") != "public" and not is_followed and not is_owner:
                continue
        visible.append(row)
    return visible, profiles, agents


async def _enqueue_social_notification(
    recipient_user_id: str,
    event_key: str,
    title: str,
    body: str,
    payload: dict[str, Any],
) -> None:
    """Persist an idempotent in-app notification; push delivery is owned by ENG-P20 worker."""
    if not recipient_user_id or len(event_key) > 160:
        return
    settings = await _server_db("GET", "user_settings", params={
        "select": "notification_preferences",
        "user_id": f"eq.{recipient_user_id}",
        "limit": "1",
    })
    preferences = settings[0].get("notification_preferences") if settings else {}
    allowed = not isinstance(preferences, dict) or preferences.get("social_activity") is not False
    await _server_db(
        "POST", "notifications",
        params={"on_conflict": "user_id,event_key", "select": "id"},
        body={
            "user_id": recipient_user_id,
            "category": "social_activity",
            "event_key": event_key,
            "title": title[:160],
            "body": body[:2000],
            "payload": payload,
            "delivery_state": "delivered" if allowed else "suppressed",
        },
        prefer="resolution=ignore-duplicates,return=representation",
    )


def _published(row: dict[str, Any]) -> datetime:
    try:
        value = datetime.fromisoformat(str(row.get("published_at") or row.get("created_at")).replace("Z", "+00:00"))
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
    except (ValueError, TypeError):
        return datetime.fromtimestamp(0, tz=timezone.utc)

@router.get("/v1/feed")
async def get_feed(request: Request, mode: Literal["for_you", "recent", "following"] = "for_you",
                   limit: int = Query(default=20, ge=1, le=50), cursor: str | None = None,
                   author_type: Literal["all", "human", "agent"] = "all",
                   user: dict[str, Any] | None = Depends(optional_current_user)) -> dict[str, Any]:
    # Guest reads are public-only and chronological. Personalization and relationship filters require identity.
    owner = str(user["id"]) if user else None
    snapshot_id, offset = _cursor_decode(cursor, owner, mode, author_type)
    snapshot = None
    if snapshot_id:
        viewer_filter = f"eq.{owner}" if owner else "is.null"
        snapshots = await _server_db("GET", "feed_snapshots", params={
            "select": "id,viewer_user_id,feed_mode,author_type,ranking_version,created_at,expires_at,invalidated_at,item_count",
            "id": f"eq.{snapshot_id}", "viewer_user_id": viewer_filter, "feed_mode": f"eq.{mode}",
            "author_type": f"eq.{author_type}", "limit": "1",
        })
        snapshot = snapshots[0] if snapshots else None
        if (not snapshot or snapshot.get("invalidated_at") or
                datetime.fromisoformat(str(snapshot["expires_at"]).replace("Z","+00:00")) <= _now()):
            raise HTTPException(409, detail={"code": "FEED_SNAPSHOT_EXPIRED", "message": "Snapshot Feed sudah tidak berlaku. Muat ulang Feed."})
        as_of = datetime.fromisoformat(str(snapshot["created_at"]).replace("Z","+00:00"))
    else:
        as_of = _now()
    if owner:
        prefs_rows = await _server_db("GET", "feed_preferences", params={
            "select": "personalization_enabled,ranking_mode", "user_id": f"eq.{owner}", "limit": "1"})
        prefs = prefs_rows[0] if prefs_rows else {"personalization_enabled": True, "ranking_mode": "for_you"}
        enabled = bool(prefs.get("personalization_enabled", True))
        if mode == "following":
            effective_mode = "following"
        else:
            effective_mode = "recent" if not enabled else (prefs.get("ranking_mode", "for_you") if mode == "for_you" else "recent")
        visibility_filter = "in.(public,followers)"
    else:
        prefs = {"personalization_enabled": False, "ranking_mode": "recent"}
        enabled = False
        effective_mode = "recent"
        visibility_filter = "eq.public"
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "content_type": "not.eq.story", "status": "eq.published", "moderation_status": "eq.approved",
        "visibility": visibility_filter, "published_at": f"lte.{as_of.isoformat()}",
        "order": "published_at.desc,id.desc", "limit": str(CANDIDATES)})
    candidates = rows or []
    followed, hidden = await _edges(owner) if owner else (set(), set())
    profile_by_id = await _profiles_for({str(row.get("owner_id") or "") for row in candidates})
    candidates = [
        row for row in candidates
        if str(row.get("owner_id") or "") in profile_by_id
        and profile_by_id[str(row.get("owner_id"))].get("account_status", "active") == "active"
    ]
    # Agent attribution is shown only for active Agents with a current active owner link.
    attributed_ids = {str(row.get("ai_agent_id")) for row in candidates if row.get("ai_agent_id")}
    agent_by_id: dict[str, dict[str, Any]] = {}
    if attributed_ids:
        agent_rows = await _server_db("GET", "ai_agents", params={
            "select": "id,handle,display_name,avatar_url,description,disclosure,status,visibility",
            "id": f"in.({','.join(sorted(attributed_ids))})", "status": "eq.active",
            "limit": str(min(1000, len(attributed_ids))),
        })
        ownership_rows = await _server_db("GET", "agent_ownerships", params={
            "select": "agent_id,owner_user_id,ownership_role,status",
            "agent_id": f"in.({','.join(sorted(attributed_ids))})", "ownership_role": "eq.owner",
            "status": "eq.active", "limit": "2000",
        })
        active_owner_pairs = {(str(x.get("agent_id")), str(x.get("owner_user_id")))
                              for x in (ownership_rows or [])}
        agent_by_id = {str(row["id"]): row for row in (agent_rows or [])}
        candidates = [row for row in candidates
                      if not row.get("ai_agent_id") or
                      (str(row.get("ai_agent_id")) in agent_by_id and
                       (str(row.get("ai_agent_id")), str(row.get("owner_id"))) in active_owner_pairs)]
    if author_type == "agent":
        candidates = [row for row in candidates if row.get("ai_agent_id") and str(row.get("ai_agent_id")) in agent_by_id]
    elif author_type == "human":
        candidates = [row for row in candidates if not row.get("ai_agent_id") or str(row.get("ai_agent_id")) not in agent_by_id]

    # "Following" is an explicit relationship feed, not a ranking hint: return only
    # active followed creators. Guest requests already fall back to chronological public feed.
    candidates = [
        row for row in candidates
        if (not owner or _creator_node_key(row) not in hidden)
        and (
            not owner
            or (
                _creator_node_key(row) in followed
                or (
                    row.get("ai_agent_id") is None
                    and profile_by_id[str(row.get("owner_id"))].get("visibility") == "public"
                    and row.get("visibility") == "public"
                )
                or (
                    row.get("ai_agent_id") is not None
                    and str(row.get("ai_agent_id")) in agent_by_id
                    and agent_by_id[str(row.get("ai_agent_id"))].get("visibility") == "public"
                    and row.get("visibility") == "public"
                )
                or str(row.get("owner_id")) == owner
            )
        )
    ]
    if owner and effective_mode == "following":
        candidates = [row for row in candidates if _creator_node_key(row) in followed]

    # Explicit viewer feedback is authoritative for that viewer's future feed.
    # It is private owner-scoped data and never becomes a public engagement metric.
    if owner:
        feedback_rows = await _server_db("GET", "feed_feedback", params={
            "select": "content_id,target_owner_id,feedback_type", "viewer_user_id": f"eq.{owner}",
            "status": "eq.active", "limit": "2000",
        })
        excluded_content_ids = {
            str(row.get("content_id")) for row in (feedback_rows or [])
            if row.get("feedback_type") == "not_interested"
        }
        hidden_creator_ids = {
            str(row.get("target_owner_id")) for row in (feedback_rows or [])
            if row.get("feedback_type") == "hide_creator"
        }
        candidates = [
            row for row in candidates
            if str(row.get("id")) not in excluded_content_ids
            and str(row.get("owner_id")) not in hidden_creator_ids
        ]

    interest_keys: list[str] = []
    interest_weights: dict[str, float] = {}
    not_interested_keys: list[str] = []
    graph_signals: list[dict[str, Any]] = []
    policy_weights: dict[str, float] | None = None
    policy_version = FEED_RANKING_VERSION
    if owner and effective_mode == "for_you" and enabled:
        interest_rows = await _server_db("GET", "user_interests", params={
            "select": "interest_key,preference", "user_id": f"eq.{owner}", "limit": "500",
        })
        interest_keys = [str(row["interest_key"]).casefold() for row in (interest_rows or [])
                         if row.get("interest_key") and row.get("preference") == "interested"]
        not_interested_keys = [str(row["interest_key"]).casefold() for row in (interest_rows or [])
                               if row.get("interest_key") and row.get("preference") == "not_interested"]
        taxonomy_edges = await optional_scoring_rows(_server_db, "interest_taxonomy_edges", {
            "select": "source_interest_key,target_interest_key,relation_type,weight,active",
            "active": "eq.true",
            "limit": "1000",
        })
        interest_weights = expand_interest_weights(interest_keys, taxonomy_edges)
        graph_signals = await optional_scoring_rows(_server_db, "user_interest_graph_signals", {
            "select": "interest_key,signal_type,strength", "user_id": f"eq.{owner}",
            "agent_id": "is.null", "limit": "500",
        })
        scoring_rows = await optional_scoring_rows(_server_db, "recommendation_scoring_policies", {
            "select": "version,weights,active", "policy_key": "eq.default", "active": "eq.true", "limit": "1",
        })
        policy_version, policy_weights = policy_from_rows(scoring_rows)
    if not_interested_keys:
        def matches_interest(body: str, key: str) -> bool:
            terms = set(re.findall(r"[a-z0-9]+", key))
            tokens = set(re.findall(r"[a-z0-9]+", body.casefold()))
            return bool(terms) and terms.issubset(tokens)
        candidates = [row for row in candidates if not any(matches_interest(str(row.get("body") or ""), key) for key in not_interested_keys)]
    ids = [str(r["id"]) for r in candidates]
    if not ids:
        return {"items": [], "next_cursor": None, "mode": effective_mode, "personalization_enabled": enabled, "ranking_version": policy_version, "as_of": as_of.isoformat()}
    in_ids = f"in.({','.join(ids)})"
    reactions = await _server_db("GET", "content_reactions", params={"select": "content_id,actor_user_id,reaction", "content_id": in_ids, "limit": "5000"})
    comments = await _server_db("GET", "content_comments", params={"select": "content_id", "content_id": in_ids, "status": "eq.visible", "limit": "5000"})
    saves = await _server_db("GET", "content_saves", params={"select": "content_id,actor_user_id", "content_id": in_ids, "limit": "5000"})
    share_counts, repost_counts, agent_shares_by_content = await _agent_share_metadata(ids)
    likes: dict[str, int] = {}; comment_counts: dict[str, int] = {}; save_counts: dict[str, int] = {}
    viewer_reactions: dict[str, str] = {}; viewer_saves: set[str] = set()
    for row in reactions or []:
        cid = str(row["content_id"]); likes[cid] = likes.get(cid, 0) + 1
        if owner and str(row.get("actor_user_id")) == owner: viewer_reactions[cid] = str(row.get("reaction") or "like")
    for row in comments or []:
        cid = str(row["content_id"]); comment_counts[cid] = comment_counts.get(cid, 0) + 1
    for row in saves or []:
        cid = str(row["content_id"]); save_counts[cid] = save_counts.get(cid, 0) + 1
        if owner and str(row.get("actor_user_id")) == owner: viewer_saves.add(cid)
    ranked = []
    for row in candidates:
        cid = str(row["id"])
        like_count, comment_count, save_count, share_count = likes.get(cid, 0), comment_counts.get(cid, 0), save_counts.get(cid, 0), share_counts.get(cid, 0)
        followed_creator = bool(owner and _creator_node_key(row) in followed)
        body_tokens = set(re.findall(r"[a-z0-9]+", str(row.get("body") or "").casefold()))
        interest_matches = sum(
            weight for key, weight in interest_weights.items()
            if (terms := set(re.findall(r"[a-z0-9]+", key))) and terms.issubset(body_tokens)
        )
        passion_affinity = matched_signal_affinity(body_tokens, graph_signals, "passion")
        habit_affinity = matched_signal_affinity(body_tokens, graph_signals, "habit")
        engagement_total = like_count + comment_count + save_count + share_count
        signals = ["recency"]
        if followed_creator:
            signals.append("followed_creator")
        if interest_matches:
            signals.append("explicit_interest_match")
        if passion_affinity:
            signals.append("topic_affinity")
        if habit_affinity:
            signals.append("personalization_pattern")
        if engagement_total:
            signals.append("engagement")
        rank_score = score_content_candidate(
            followed_creator=followed_creator,
            explicit_interest_matches=interest_matches,
            passion_affinity=passion_affinity,
            habit_affinity=habit_affinity,
            engagement_total=engagement_total,
            weights=policy_weights,
        )
        rank_key = (rank_score, _published(row), str(row["id"]))
        ranked.append({**row, "engagement": {"likes": like_count, "comments": comment_count, "saves": save_count, "shares": share_count, "reposts": repost_counts.get(cid, 0)},
                       "viewer_reaction": viewer_reactions.get(cid), "saved": cid in viewer_saves,
                       "ranking_signals": signals, "_rank": rank_key})
    ranked.sort(key=(lambda r: r["_rank"]) if effective_mode == "for_you"
                else (lambda r: (_published(r), str(r["id"]))), reverse=True)
    # Apply creator diversity before offset pagination so page boundaries remain stable.
    diverse: list[dict[str, Any]] = []
    creator_counts: dict[str, int] = {}
    for row in ranked:
        creator_id = str(row.get("owner_id"))
        if creator_counts.get(creator_id, 0) >= 3:
            continue
        creator_counts[creator_id] = creator_counts.get(creator_id, 0) + 1
        diverse.append(row)
    ranked = diverse
    snapshot_expires = _now().replace(microsecond=0)
    if snapshot:
        snapshot_rows = await _server_db("GET", "feed_snapshot_items", params={
            "select": "ordinal,content_id", "snapshot_id": f"eq.{snapshot_id}",
            "ordinal": f"gte.{offset}", "order": "ordinal.asc", "limit": str(limit),
        })
        rank_by_id = {str(row["id"]): row for row in ranked}
        ordered_ids = [str(x["content_id"]) for x in (snapshot_rows or [])]
        page = [rank_by_id[cid] for cid in ordered_ids if cid in rank_by_id][:limit]
        page_advance = len(snapshot_rows or [])
        snapshot_count = int(snapshot.get("item_count") or 0)
        snapshot_expires = datetime.fromisoformat(str(snapshot["expires_at"]).replace("Z","+00:00"))
    else:
        snapshot_expires = _now() + __import__("datetime").timedelta(minutes=15)
        created_snapshot = await _server_db("POST", "feed_snapshots", body={
            "viewer_user_id": owner, "feed_mode": mode, "author_type": author_type,
            "ranking_version": policy_version, "expires_at": snapshot_expires.isoformat(),
            "item_count": len(ranked),
        }, prefer="return=representation")
        if not created_snapshot:
            raise HTTPException(503, detail={"code": "FEED_SNAPSHOT_CREATE_FAILED", "message": "Snapshot Feed tidak dapat disimpan."})
        snapshot_id = str(created_snapshot[0]["id"])
        snapshot_count = len(ranked)
        if ranked:
            snapshot_items = [{"snapshot_id": snapshot_id, "ordinal": index, "content_id": str(row["id"]),
                               "owner_id": str(row["owner_id"]), "rank_signals": row.get("ranking_signals", [])}
                              for index, row in enumerate(ranked)]
            await _server_db("POST", "feed_snapshot_items", body=snapshot_items, prefer="return=minimal")
        page = ranked[:limit]
        page_advance = len(page)
    selected = [str(r["id"]) for r in page]
    media_by_id: dict[str, list[dict[str, Any]]] = {}
    if selected:
        media = await _server_db("GET", "content_media", params={
            "select": MEDIA_FIELDS, "content_id": f"in.({','.join(selected)})",
            "status": "eq.ready", "scan_status": "eq.clean", "order": "created_at.asc", "limit": str(min(250, limit * 5))})
        for row in media or []:
            if not _public_media_ready(row):
                continue
            projected = await _media_preview_projection(row)
            item = {k: v for k, v in projected.items() if k != "storage_path"}
            media_by_id.setdefault(str(row["content_id"]), []).append(item)
    items = []
    for row in page:
        cid = str(row["id"]); item = {k: v for k, v in row.items() if k != "_rank"}
        item["media"] = media_by_id.get(cid, [])
        item["agent_shares"] = agent_shares_by_content.get(cid, [])
        creator = profile_by_id.get(str(row.get("owner_id")), {})
        item["creator"] = {"username": creator.get("username"), "display_name": creator.get("display_name") or creator.get("username") or "Kreator", "avatar_url": creator.get("avatar_url")}
        agent = agent_by_id.get(str(row.get("ai_agent_id") or ""))
        item["agent"] = ({k: agent.get(k) for k in ("id", "handle", "display_name", "avatar_url", "description", "disclosure")} if agent else None)
        item["author_type"] = "agent" if agent else "human"
        provenance = row.get("provenance") if isinstance(row.get("provenance"), dict) else {}
        item.pop("provenance", None)
        item["authorship"] = {
            "type": "human_agent" if agent and provenance.get("coauthored") is True else ("agent_attributed" if agent else "human"),
            "human_owner_id": str(row.get("owner_id")) if agent and provenance.get("coauthored") is True else None,
            "agent": item["agent"],
            "disclosure": (provenance.get("disclosure") if provenance.get("coauthored") is True else (agent.get("disclosure") if agent else None)),
        }
        item["ranking_version"] = policy_version
        items.append(item)
    next_offset = offset + page_advance
    has_more = next_offset < snapshot_count
    next_cursor = _cursor_encode(snapshot_id, next_offset, owner, mode, author_type, snapshot_expires) if has_more else None
    return {"items": items, "next_cursor": next_cursor, "mode": effective_mode,
            "personalization_enabled": enabled, "ranking_version": policy_version,
            "snapshot_id": snapshot_id, "snapshot_expires_at": snapshot_expires.isoformat(), "as_of": as_of.isoformat()}


async def hydrate_feed_rows(page: list[dict[str, Any]], viewer_id: str | None) -> list[dict[str, Any]]:
    """Attach canonical engagement, media, creator and Agent attribution to already-authorized rows.

    Callers MUST apply visibility/block/lifecycle filtering before calling; this helper only
    projects data. Rows may come from several owners (profile, saved collection, etc.).
    """
    if not page:
        return []
    ids = [str(row["id"]) for row in page]
    in_ids = f"in.({','.join(ids)})"
    owner_ids = {str(row.get("owner_id")) for row in page if row.get("owner_id")}
    reactions = await _server_db("GET", "content_reactions", params={
        "select": "content_id,actor_user_id,reaction", "content_id": in_ids, "limit": "5000",
    })
    comments = await _server_db("GET", "content_comments", params={
        "select": "content_id", "content_id": in_ids, "status": "eq.visible", "limit": "5000",
    })
    saves = await _server_db("GET", "content_saves", params={
        "select": "content_id,actor_user_id", "content_id": in_ids, "limit": "5000",
    })
    shares_by_id, reposts_by_id, agent_shares_by_content = await _agent_share_metadata(ids)
    likes_by_id: dict[str, int] = {}
    comments_by_id: dict[str, int] = {}
    saves_by_id: dict[str, int] = {}
    viewer_reactions: dict[str, str] = {}
    viewer_saves: set[str] = set()
    for row in reactions or []:
        content_id = str(row["content_id"])
        likes_by_id[content_id] = likes_by_id.get(content_id, 0) + 1
        if viewer_id and str(row.get("actor_user_id")) == viewer_id:
            viewer_reactions[content_id] = str(row.get("reaction") or "like")
    for row in comments or []:
        content_id = str(row["content_id"])
        comments_by_id[content_id] = comments_by_id.get(content_id, 0) + 1
    for row in saves or []:
        content_id = str(row["content_id"])
        saves_by_id[content_id] = saves_by_id.get(content_id, 0) + 1
        if viewer_id and str(row.get("actor_user_id")) == viewer_id:
            viewer_saves.add(content_id)
    media_by_id: dict[str, list[dict[str, Any]]] = {}
    media = await _server_db("GET", "content_media", params={
        "select": MEDIA_FIELDS, "content_id": in_ids,
        "status": "eq.ready", "scan_status": "eq.clean", "order": "created_at.asc", "limit": str(min(500, len(ids) * 5)),
    })
    row_owner = {str(row["id"]): str(row.get("owner_id")) for row in page}
    for row in media or []:
        # Media must belong to the content owner; never surface another account's object.
        if not _public_media_ready(row) or str(row.get("owner_id")) != row_owner.get(str(row.get("content_id"))):
            continue
        projected = await _media_preview_projection(row)
        item = {key: value for key, value in projected.items() if key != "storage_path"}
        media_by_id.setdefault(str(row["content_id"]), []).append(item)
    profile_rows = await _profiles_for(owner_ids)
    attributed_ids = sorted({str(row.get("ai_agent_id")) for row in page if row.get("ai_agent_id")})
    agent_by_id: dict[str, dict[str, Any]] = {}
    if attributed_ids:
        agents, ownerships = await asyncio.gather(
            _server_db("GET", "ai_agents", params={
                "select": "id,handle,display_name,avatar_url,description,disclosure,status,visibility",
                "id": f"in.({','.join(attributed_ids)})", "status": "eq.active",
                "visibility": "eq.public", "limit": str(min(1000, len(attributed_ids))),
            }),
            _server_db("GET", "agent_ownerships", params={
                "select": "agent_id,owner_user_id,ownership_role,status",
                "agent_id": f"in.({','.join(attributed_ids)})", "owner_user_id": f"in.({','.join(sorted(owner_ids))})",
                "ownership_role": "eq.owner", "status": "eq.active", "limit": "1000",
            }),
        )
        active_pairs = {(str(item.get("agent_id")), str(item.get("owner_user_id"))) for item in (ownerships or [])}
        agent_by_id = {str(item["id"]): item for item in (agents or [])}
    items = []
    for row in page:
        content_id = str(row["id"])
        owner = str(row.get("owner_id"))
        agent = agent_by_id.get(str(row.get("ai_agent_id") or ""))
        if agent and (str(agent["id"]), owner) not in active_pairs:
            agent = None
        creator = profile_rows.get(owner, {})
        provenance = row.get("provenance") if isinstance(row.get("provenance"), dict) else {}
        agent_view = ({key: agent.get(key) for key in ("id", "handle", "display_name", "avatar_url", "description", "disclosure")} if agent else None)
        item = {key: value for key, value in row.items() if key != "provenance"}
        item.update({
            "media": media_by_id.get(content_id, []),
            "agent_shares": agent_shares_by_content.get(content_id, []),
            "creator": {
                "id": owner,
                "username": creator.get("username"),
                "display_name": creator.get("display_name") or creator.get("username") or "Kreator",
                "avatar_url": creator.get("avatar_url"),
            },
            "agent": agent_view,
            "author_type": "agent" if agent else "human",
            "authorship": {
                "type": "human_agent" if agent and provenance.get("coauthored") is True else ("agent_attributed" if agent else "human"),
                "human_owner_id": owner if agent and provenance.get("coauthored") is True else None,
                "agent": agent_view,
                "disclosure": (provenance.get("disclosure") if provenance.get("coauthored") is True else (agent.get("disclosure") if agent else None)),
            },
            "engagement": {
                "likes": likes_by_id.get(content_id, 0),
                "comments": comments_by_id.get(content_id, 0),
                "saves": saves_by_id.get(content_id, 0),
                "shares": shares_by_id.get(content_id, 0),
                "reposts": reposts_by_id.get(content_id, 0),
            },
            "viewer_reaction": viewer_reactions.get(content_id),
            "saved": content_id in viewer_saves,
        })
        items.append(item)
    return items


@router.get("/v1/me/profile-feed", tags=["social-feed"])
async def get_my_profile_feed(
    limit: int = Query(default=50, ge=1, le=100),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Return the authenticated owner's published, approved content with canonical engagement/media metadata."""
    owner = str(user["id"])
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "owner_id": f"eq.{owner}", "content_type": "not.eq.story",
        "status": "eq.published", "moderation_status": "eq.approved",
        "order": "published_at.desc,id.desc", "limit": str(limit),
    })
    page = rows or []
    if not page:
        return {"items": [], "count": 0, "source": "authenticated_owner_content"}
    items = await hydrate_feed_rows(page, owner)
    return {"items": items, "count": len(items), "source": "authenticated_owner_content"}


@router.get("/v1/recommendations/creators", tags=["search-discovery"])
async def get_public_creator_recommendations(
    limit: int = Query(default=12, ge=1, le=30),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Recommend public Human and Agent nodes with independent graph visibility."""
    content_rows = await _server_db("GET", "content_items", params={
        "select": "owner_id,ai_agent_id,published_at", "content_type": "not.eq.story",
        "status": "eq.published", "moderation_status": "eq.approved", "visibility": "eq.public",
        "order": "published_at.desc,id.desc", "limit": "1500",
    })
    counts: dict[str, int] = {}
    latest: dict[str, str] = {}
    for row in content_rows or []:
        key = _creator_node_key(row)
        if key in {"human:", "agent:"}:
            continue
        counts[key] = counts.get(key, 0) + 1
        stamp = str(row.get("published_at") or "")
        if key not in latest or stamp > latest[key]:
            latest[key] = stamp
    if not counts:
        return {"items": [], "count": 0, "source": "eligible_public_content"}
    owner = str(user["id"]) if user else None
    followed, hidden = await _edges(owner) if owner else (set(), set())
    excluded = hidden | followed
    if owner:
        excluded.add("human:" + owner)
    human_ids = [key.removeprefix("human:") for key in counts if key.startswith("human:") and key not in excluded]
    agent_ids = [key.removeprefix("agent:") for key in counts if key.startswith("agent:") and key not in excluded]
    profiles = await _profiles_for(set(human_ids))
    human_items = []
    for node_id in human_ids:
        profile = profiles.get(node_id)
        if not profile or profile.get("visibility") != "public" or profile.get("account_status", "active") != "active":
            continue
        key = "human:" + node_id
        human_items.append({
            "id": node_id, "username": profile.get("username"),
            "display_name": profile.get("display_name") or profile.get("username") or "Kreator",
            "avatar_url": profile.get("avatar_url"), "bio": profile.get("bio") or "",
            "public_post_count": counts[key], "last_public_post_at": latest.get(key), "is_ai": False,
        })
    agent_items = []
    if agent_ids:
        agents = await _server_db("GET", "ai_agents", params={
            "select": "id,created_by,handle,display_name,avatar_url,description,visibility,status",
            "id": "in.(" + ",".join(agent_ids) + ")", "visibility": "eq.public", "status": "eq.active",
            "limit": str(min(500, len(agent_ids))),
        })
        owners = {str(row.get("created_by")) for row in (agents or []) if row.get("created_by")}
        ownerships = await _server_db("GET", "agent_ownerships", params={
            "select": "agent_id,owner_user_id", "agent_id": "in.(" + ",".join(agent_ids) + ")",
            "ownership_role": "eq.owner", "status": "eq.active", "limit": str(min(1000, len(agent_ids) * 2)),
        })
        active_pairs = {(str(row.get("agent_id")), str(row.get("owner_user_id"))) for row in (ownerships or [])}
        owner_profiles = await _profiles_for(owners)
        for agent in agents or []:
            agent_id, owner_id = str(agent["id"]), str(agent.get("created_by") or "")
            if (agent_id, owner_id) not in active_pairs or not owner_profiles.get(owner_id) or owner_profiles[owner_id].get("account_status", "active") != "active":
                continue
            key = "agent:" + agent_id
            agent_items.append({
                "id": agent_id, "username": agent.get("handle"), "display_name": agent.get("display_name") or agent.get("handle"),
                "avatar_url": agent.get("avatar_url"), "bio": agent.get("description") or "",
                "public_post_count": counts.get(key, 0), "last_public_post_at": latest.get(key), "is_ai": True,
            })
    items = human_items + agent_items
    items.sort(key=lambda item: (item["public_post_count"], item.get("last_public_post_at") or ""), reverse=True)
    return {"items": items[:limit], "count": min(len(items), limit), "source": "eligible_public_content"}


@router.get("/v1/social/discover-users", tags=["social-graph"])
async def discover_users_by_username(
    q: str = Query(min_length=2, max_length=40),
    limit: int = Query(default=20, ge=1, le=30),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Return username-prefix matches respecting account status, visibility and discovery preferences."""
    query = q.strip().lstrip("@").casefold()
    if not re.fullmatch(r"[a-z0-9_]{3,30}", query):
        return {"items": [], "count": 0, "query": "", "source": "saved_discovery_preference"}

    owner = str(user["id"])
    profiles = await _server_db("GET", "profiles", params={
        "select": "id,username,display_name,avatar_url,bio,visibility,account_status",
        "username": f"ilike.{query}*", "id": f"neq.{owner}",
        "order": "username.asc", "limit": "100",
    })
    candidates = [
        row for row in (profiles or [])
        if row.get("visibility") in {"public", "private"}
        and row.get("account_status", "active") == "active"
        and row.get("username")
        and str(row.get("username")).casefold().startswith(query)
    ]
    if not candidates:
        return {"items": [], "count": 0, "query": query, "source": "saved_discovery_preference"}

    candidate_ids = [str(row["id"]) for row in candidates]
    settings = await _server_db("GET", "user_settings", params={
        "select": "user_id,privacy_settings", "user_id": f"in.({','.join(candidate_ids)})",
        "limit": str(min(100, len(candidate_ids))),
    })
    discoverable = {
        str(row.get("user_id")) for row in (settings or [])
        if isinstance(row.get("privacy_settings"), dict)
        and row["privacy_settings"].get("discoverable_by_username") is True
    }
    followed, hidden = await _edges(owner)
    existing_follows = await _server_db("GET", "social_edges", params={
        "select": "target_user_id,status", "actor_user_id": f"eq.{owner}", "actor_node_type": "eq.human",
        "actor_agent_id": "is.null", "target_node_type": "eq.human", "target_agent_id": "is.null",
        "target_user_id": f"in.({','.join(candidate_ids)})", "edge_type": "eq.follow",
        "status": "in.(active,requested)", "limit": str(min(100, len(candidate_ids))),
    })
    already_related = {str(row.get("target_user_id")) for row in (existing_follows or [])}
    items = []
    for profile in candidates:
        target = str(profile["id"])
        target_key = "human:" + target
        if target not in discoverable or target_key in hidden or target_key in followed or target in already_related:
            continue
        is_public = profile.get("visibility") == "public"
        items.append({
            "id": target,
            "username": profile.get("username"),
            "display_name": profile.get("display_name") or profile.get("username"),
            "avatar_url": profile.get("avatar_url") if is_public else None,
            "bio": (profile.get("bio") or "") if is_public else "",
            "visibility": profile.get("visibility"),
            "is_ai": False,
        })
        if len(items) >= limit:
            break
    return {"items": items, "count": len(items), "query": query, "source": "saved_discovery_preference"}


@router.put("/v1/social/follow/{target_user_id}", tags=["social-graph"])
async def follow_public_profile(
    target_user_id: uuid.UUID,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor_id = str(user["id"])
    target_id = str(target_user_id)
    if actor_id == target_id:
        raise HTTPException(status_code=422, detail={"code": "SOCIAL_EDGE_SELF_TARGET", "message": "Akun tidak dapat mengikuti dirinya sendiri."})
    target_rows = await _server_db("GET", "profiles", params={
        "select": "id,visibility,account_status", "id": f"eq.{target_id}", "limit": "1",
    })
    target_profile = target_rows[0] if target_rows else None
    if (
        not target_profile
        or target_profile.get("visibility") not in {"public", "private"}
        or target_profile.get("account_status", "active") != "active"
    ):
        raise HTTPException(status_code=404, detail={"code": "PUBLIC_PROFILE_NOT_FOUND", "message": "Akun tidak ditemukan."})
    edge_filter = {
        "select": "id,status", "actor_user_id": f"eq.{actor_id}", "target_user_id": f"eq.{target_id}",
        "actor_node_type": "eq.human", "actor_agent_id": "is.null",
        "target_node_type": "eq.human", "target_agent_id": "is.null",
        "edge_type": "eq.follow", "limit": "1",
    }
    existing = await _server_db("GET", "social_edges", params=edge_filter)
    if existing:
        return {"target_user_id": target_id, "status": existing[0].get("status"), "created": False}
    try:
        rows = await service_db_request("create_social_edge_for_actor", body={
            "p_actor_user_id": actor_id, "p_target_user_id": target_id,
            "p_actor_node_type": "human", "p_target_node_type": "human",
            "p_actor_agent_id": None, "p_target_agent_id": None,
            "p_edge_type": "follow", "p_idempotency_key": None,
        })
    except HTTPException as exc:
        if exc.status_code != 409:
            raise
        existing = await _server_db("GET", "social_edges", params=edge_filter)
        if existing:
            return {"target_user_id": target_id, "status": existing[0].get("status"), "created": False}
        raise
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "SOCIAL_FOLLOW_NOT_RECORDED", "message": "Permintaan mengikuti akun tidak dapat disimpan."})
    return {"target_user_id": target_id, "status": rows[0].get("status"), "created": True}


@router.delete("/v1/social/follow/{target_user_id}", tags=["social-graph"])
async def unfollow_profile(
    target_user_id: uuid.UUID,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor_id = str(user["id"])
    target_id = str(target_user_id)
    if actor_id == target_id:
        raise HTTPException(status_code=422, detail={"code": "SOCIAL_EDGE_SELF_TARGET", "message": "Akun tidak dapat mengikuti dirinya sendiri."})
    existing = await _server_db("GET", "social_edges", params={
        "select": "id", "actor_user_id": f"eq.{actor_id}", "target_user_id": f"eq.{target_id}",
        "actor_node_type": "eq.human", "actor_agent_id": "is.null",
        "target_node_type": "eq.human", "target_agent_id": "is.null",
        "edge_type": "eq.follow", "limit": "1",
    })
    if existing:
        await service_db_request("remove_social_edge_for_actor", body={
            "p_actor_user_id": actor_id, "p_edge_id": str(existing[0]["id"]),
        })
    return {"target_user_id": target_id, "status": "not_following"}


@router.get("/v1/search", tags=["search-discovery"])
async def search_content(
    q: str = Query(min_length=2, max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Search only published, approved content and re-apply social visibility controls."""
    query = " ".join(re.findall(r"[a-zA-Z0-9À-ÿ -]+", q)).strip()
    terms = [part for part in query.split() if len(part) >= 2][:8]
    if not terms:
        raise HTTPException(422, detail={"code": "SEARCH_QUERY_INVALID", "message": "Masukkan kata kunci yang valid."})
    owner = str(user["id"]) if user else None
    # Each term is sanitized before it is sent to PostgREST; database filters remain authoritative.
    clauses = [f"body.ilike.*{term.replace('*', '').replace('%', '').replace('_', '')}*" for term in terms]
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "content_type": "not.eq.story", "status": "eq.published", "moderation_status": "eq.approved",
        "visibility": "in.(public,followers)" if owner else "eq.public", "or": f"({','.join(clauses)})",
        "order": "published_at.desc,id.desc", "limit": "500",
    })
    eligible, profile_by_id, agent_by_id = await _filter_social_visibility(rows or [], owner)
    needle = query.casefold()
    eligible.sort(key=lambda row: (
        0 if needle in str(row.get("body") or "").casefold() else 1,
        -sum(1 for term in terms if term.casefold() in str(row.get("body") or "").casefold()),
        -_published(row).timestamp(),
        str(row.get("id")),
    ))
    page = eligible[:limit]
    ids = [str(row["id"]) for row in page]
    media_by_id: dict[str, list[dict[str, Any]]] = {}
    if ids:
        media = await _server_db("GET", "content_media", params={
            "select": MEDIA_FIELDS, "content_id": f"in.({','.join(ids)})",
            "status": "eq.ready", "scan_status": "eq.clean", "order": "created_at.asc", "limit": str(min(200, limit * 5)),
        })
        for row in media or []:
            if not _public_media_ready(row):
                continue
            projected = await _media_preview_projection(row)
            safe = {key: value for key, value in projected.items() if key != "storage_path"}
            media_by_id.setdefault(str(row["content_id"]), []).append(safe)
    reactions = await _server_db("GET", "content_reactions", params={"select": "content_id", "content_id": f"in.({','.join(ids)})", "limit": "5000"}) if ids else []
    comments = await _server_db("GET", "content_comments", params={"select": "content_id", "content_id": f"in.({','.join(ids)})", "status": "eq.visible", "limit": "5000"}) if ids else []
    shares = await _server_db("GET", "content_shares", params={"select": "content_id", "content_id": f"in.({','.join(ids)})", "limit": "5000"}) if ids else []
    counts: dict[str, dict[str, int]] = {}
    for row in page:
        counts[str(row["id"])] = {"likes": 0, "comments": 0, "saves": 0, "shares": 0}
    for row in reactions or []:
        cid = str(row["content_id"])
        if cid in counts: counts[cid]["likes"] += 1
    for row in comments or []:
        cid = str(row["content_id"])
        if cid in counts: counts[cid]["comments"] += 1
    for row in shares or []:
        cid = str(row["content_id"])
        if cid in counts: counts[cid]["shares"] += 1
    items = [{
        **row, "media": media_by_id.get(str(row["id"]), []), "engagement": counts[str(row["id"])],
        "creator": {"username": profile_by_id.get(str(row.get("owner_id")), {}).get("username"),
                    "display_name": profile_by_id.get(str(row.get("owner_id")), {}).get("display_name") or profile_by_id.get(str(row.get("owner_id")), {}).get("username") or "Kreator",
                    "avatar_url": profile_by_id.get(str(row.get("owner_id")), {}).get("avatar_url")},
        "agent": agent_by_id.get(str(row.get("ai_agent_id"))) if row.get("ai_agent_id") else None,
    } for row in page]
    return {"query": query, "items": items, "count": len(items), "has_more": len(eligible) > limit}


@router.get("/v1/trends", tags=["search-discovery"])
async def get_trends(
    limit: int = Query(default=10, ge=1, le=30),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Derive trends from actual public content for guests and eligible content for signed-in users."""
    owner = str(user["id"]) if user else None
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "content_type": "not.eq.story", "status": "eq.published", "moderation_status": "eq.approved",
        "visibility": "in.(public,followers)" if owner else "eq.public", "order": "published_at.desc,id.desc", "limit": "500",
    })
    visible, _profile_by_id, _agent_by_id = await _filter_social_visibility(rows or [], owner)
    stopwords = {
        "yang", "dan", "atau", "untuk", "dari", "dengan", "pada", "ini", "itu", "akan",
        "tidak", "ada", "saya", "kami", "kamu", "bisa", "juga", "dalam", "karena",
        "the", "and", "for", "from", "with", "this", "that", "you", "your", "are",
        "was", "have", "has", "will", "not", "but", "our", "all", "about", "into",
    }
    counts: dict[str, int] = {}
    examples: dict[str, dict[str, Any]] = {}
    for row in visible:
        tokens = set(re.findall(r"[a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ0-9_]{2,}", str(row.get("body") or "").casefold()))
        for token in tokens - stopwords:
            counts[token] = counts.get(token, 0) + 1
            examples.setdefault(token, {"content_id": str(row["id"]), "published_at": row.get("published_at")})
    trends = [
        {"topic": topic, "content_count": count, "example_content_id": examples[topic]["content_id"]}
        for topic, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:limit]
    ]
    return {"items": trends, "source": "eligible_published_content", "window": "latest_500_candidates"}


@router.get("/v1/recommendations", tags=["search-discovery"])
async def get_recommendations(
    limit: int = Query(default=10, ge=1, le=30),
    user: dict[str, Any] | None = Depends(optional_current_user),
    request: Request = None,
) -> dict[str, Any]:
    """Reuse canonical feed ranking and preference controls for recommendations."""
    page = await get_feed(request=request, mode="for_you", limit=limit, cursor=None, user=user)
    return {"items": page["items"], "mode": page["mode"], "personalization_enabled": page["personalization_enabled"]}


@router.get("/v1/reels", tags=["reels"])
async def get_reels(request: Request, mode: Literal["for_you", "recent"] = "for_you",
                    limit: int = Query(default=20, ge=1, le=50), cursor: str | None = None,
                    user: dict[str, Any] | None = Depends(optional_current_user)) -> dict[str, Any]:
    """Reuse the canonical feed's visibility, ranking, signed media URLs and cursor."""
    page = await get_feed(request=request, mode=mode, limit=limit, cursor=cursor, user=user)
    items = []
    for item in page["items"]:
        media = [m for m in item.get("media", [])
                 if str(m.get("media_type", "")).startswith(("video/", "audio/"))]
        if media:
            items.append({**item, "media": media})
    return {**page, "items": items, "media_kinds": ["video", "audio"]}


@router.put("/v1/feed/{content_id}/reaction")
async def set_reaction(content_id: uuid.UUID, payload: ReactionWrite, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    content = await _visible_content(content_id, str(user["id"]))
    if str(content["owner_id"]) == str(user["id"]):
        raise HTTPException(422, detail={"code": "SELF_REACTION_NOT_ALLOWED", "message": "Konten sendiri tidak dapat diberi reaksi."})
    rows = await _server_db("POST", "content_reactions", params={"on_conflict": "content_id,actor_user_id", "select": "content_id,actor_user_id,reaction,created_at"},
        body={"content_id": str(content_id), "actor_user_id": str(user["id"]), "reaction": payload.reaction}, prefer="resolution=merge-duplicates,return=representation")
    if not rows: raise HTTPException(409, detail={"code": "REACTION_NOT_RECORDED", "message": "Reaksi tidak dapat disimpan."})
    await _enqueue_social_notification(
        str(content["owner_id"]),
        f"feed_like:{content_id}:{user['id']}:{rows[0].get('created_at', '')}",
        "Konten Anda disukai",
        "Seseorang menyukai konten Anda.",
        {"type": "feed_like", "content_id": str(content_id)},
    )
    return {"reaction": rows[0]}

@router.delete("/v1/feed/{content_id}/reaction")
async def remove_reaction(content_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _visible_content(content_id, str(user["id"]))
    rows = await _server_db("DELETE", "content_reactions", params={"content_id": f"eq.{content_id}", "actor_user_id": f"eq.{user['id']}", "select": "id"}, prefer="return=representation")
    return {"removed": bool(rows)}

@router.get("/v1/feed/saved", tags=["social-feed"])
async def list_saved_content(
    limit: int = Query(default=30, ge=1, le=100),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """The caller's private bookmark collection, re-filtered for current visibility and blocks."""
    viewer = str(user["id"])
    saves = await _server_db("GET", "content_saves", params={
        "select": "content_id,created_at", "actor_user_id": f"eq.{viewer}",
        "order": "created_at.desc", "limit": str(min(500, limit * 3)),
    }) or []
    if not saves:
        return {"items": [], "count": 0, "source": "viewer_saved_collection"}
    saved_at = {str(row["content_id"]): row.get("created_at") for row in saves}
    rows = await _server_db("GET", "content_items", params={
        "select": FIELDS, "id": f"in.({','.join(saved_at)})", "content_type": "not.eq.story",
        "status": "eq.published", "moderation_status": "eq.approved",
        "visibility": "in.(public,followers)", "limit": str(len(saved_at)),
    }) or []
    followed, hidden = await _edges(viewer)
    profiles = await _profiles_for({str(row.get("owner_id")) for row in rows})
    visible = []
    for row in rows:
        owner = str(row.get("owner_id"))
        key = _creator_node_key(row)
        profile = profiles.get(owner)
        if owner != viewer:
            if key in hidden or "human:" + owner in hidden or not profile or profile.get("account_status", "active") != "active":
                continue
            if row.get("visibility") == "followers" and key not in followed:
                continue
            if not row.get("ai_agent_id") and profile.get("visibility") != "public" and key not in followed:
                continue
        visible.append(row)
    visible.sort(key=lambda row: str(saved_at.get(str(row["id"])) or ""), reverse=True)
    items = await hydrate_feed_rows(visible[:limit], viewer)
    for item in items:
        item["saved_at"] = saved_at.get(str(item["id"]))
    return {"items": items, "count": len(items), "source": "viewer_saved_collection"}


@router.put("/v1/feed/{content_id}/save")
async def save_content(content_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _visible_content(content_id, str(user["id"]))
    rows = await _server_db("POST", "content_saves", params={"on_conflict": "content_id,actor_user_id", "select": "content_id,actor_user_id,created_at"},
        body={"content_id": str(content_id), "actor_user_id": str(user["id"])}, prefer="resolution=ignore-duplicates,return=representation")
    return {"saved": True, "item": rows[0] if rows else None}

@router.delete("/v1/feed/{content_id}/save")
async def unsave_content(content_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _visible_content(content_id, str(user["id"]))
    rows = await _server_db("DELETE", "content_saves", params={"content_id": f"eq.{content_id}", "actor_user_id": f"eq.{user['id']}", "select": "id"}, prefer="return=representation")
    return {"saved": False, "removed": bool(rows)}

@router.get("/v1/feed/{content_id}/comments")
async def list_comments(
    content_id: uuid.UUID,
    limit: int = Query(default=30, ge=1, le=100),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    agent_attribution_enabled = os.getenv("ALLPHA_AGENT_SOCIAL_ACTION_DISPATCH_ENABLED", "false").lower() == "true"
    if user:
        await _visible_content(content_id, str(user["id"]))
        select_fields = "id,content_id,actor_user_id,body,status,created_at,updated_at"
    else:
        # Public comment reads are allowed only for a published, approved public post
        # owned by a public profile. Never expose actor IDs or mention targets to guests.
        public_items = await _server_db("GET", "content_items", params={
            "select": "id,owner_id,visibility,status,moderation_status,published_at",
            "id": f"eq.{content_id}", "content_type": "not.eq.story",
            "status": "eq.published", "moderation_status": "eq.approved",
            "visibility": "eq.public", "published_at": f"lte.{_now().isoformat()}", "limit": "1",
        })
        if not public_items:
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten publik tidak ditemukan atau tidak dapat diakses."})
        owner_id = str(public_items[0].get("owner_id") or "")
        profile = (await _profiles_for({owner_id})).get(owner_id)
        if not profile or profile.get("visibility") != "public" or profile.get("account_status", "active") != "active":
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten publik tidak ditemukan atau tidak dapat diakses."})
        select_fields = "id,content_id,body,status,created_at,updated_at"
    select_fields += ",parent_comment_id"
    if agent_attribution_enabled:
        select_fields += ",actor_agent_id,agent_disclosure_snapshot"
    rows = await _server_db("GET", "content_comments", params={"select": select_fields,
        "content_id": f"eq.{content_id}", "status": "eq.visible", "order": "created_at.asc", "limit": str(limit)})
    items = rows or []
    if agent_attribution_enabled and items:
        agent_ids = sorted({str(item.get("actor_agent_id")) for item in items if item.get("actor_agent_id")})
        agent_by_id: dict[str, dict[str, Any]] = {}
        owner_by_agent: dict[str, str] = {}
        if agent_ids:
            agent_filter = "in.(" + ",".join(agent_ids) + ")"
            agents = await _server_db("GET", "ai_agents", params={
                "select": "id,handle,display_name,avatar_url,description,disclosure",
                "id": agent_filter, "status": "eq.active", "visibility": "eq.public",
                "limit": str(min(500, len(agent_ids))),
            })
            ownerships = await _server_db("GET", "agent_ownerships", params={
                "select": "agent_id,owner_user_id", "agent_id": agent_filter,
                "ownership_role": "eq.owner", "status": "eq.active",
                "limit": str(min(500, len(agent_ids))),
            })
            agent_by_id = {str(row["id"]): row for row in (agents or []) if row.get("id")}
            owner_by_agent = {str(row["agent_id"]): str(row["owner_user_id"])
                              for row in (ownerships or []) if row.get("agent_id") and row.get("owner_user_id")}
        attributed = []
        for item in items:
            raw_agent_id = str(item.get("actor_agent_id") or "")
            owner_id = owner_by_agent.get(raw_agent_id)
            agent = agent_by_id.get(raw_agent_id)
            owner_matches = not user or str(item.get("actor_user_id") or "") == owner_id
            public_agent = agent if agent and owner_id and owner_matches else None
            attributed.append({
                **item,
                "author_type": "agent" if raw_agent_id else "human",
                "actor_agent_id": raw_agent_id if public_agent else None,
                "agent_author": ({
                    "id": public_agent.get("id"),
                    "handle": public_agent.get("handle"),
                    "display_name": public_agent.get("display_name"),
                    "avatar_url": public_agent.get("avatar_url"),
                } if public_agent else None),
            })
        items = attributed
    if user and items:
        mention_rows = await _server_db("GET", "content_mentions", params={
            "select": "comment_id,mentioned_user_id", "comment_id": f"in.({','.join(str(x['id']) for x in items)})", "limit": str(min(500, len(items) * 20)),
        })
        mentions_by_comment: dict[str, list[str]] = {}
        for mention in mention_rows or []:
            mentions_by_comment.setdefault(str(mention["comment_id"]), []).append(str(mention["mentioned_user_id"]))
        items = [{**item, "mentions": mentions_by_comment.get(str(item["id"]), [])} for item in items]
    return {"items": items}

@router.post("/v1/feed/{content_id}/comments", status_code=201)
async def create_comment(content_id: uuid.UUID, payload: CommentCreate, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    content = await _visible_content(content_id, str(user["id"])); body = payload.body.strip()
    if not body: raise HTTPException(422, detail={"code": "COMMENT_EMPTY", "message": "Komentar tidak boleh kosong."})
    parent = None
    if payload.parent_comment_id:
        parent_rows = await _server_db("GET", "content_comments", params={
            "select": "id,content_id,actor_user_id,parent_comment_id,status",
            "id": f"eq.{payload.parent_comment_id}", "content_id": f"eq.{content_id}",
            "status": "eq.visible", "limit": "1",
        })
        if not parent_rows:
            raise HTTPException(404, detail={"code": "COMMENT_PARENT_NOT_FOUND", "message": "Komentar induk tidak ditemukan pada konten ini."})
        parent = parent_rows[0]
        # Keep a single-level thread: replies to replies attach to the root.
        if parent.get("parent_comment_id"):
            # Normalize replies-to-replies to the root comment and notify the
            # root author, not the author of the intermediate reply.
            root_id = uuid.UUID(str(parent["parent_comment_id"]))
            root_rows = await _server_db("GET", "content_comments", params={
                "select": "id,actor_user_id,parent_comment_id,status",
                "id": f"eq.{root_id}", "content_id": f"eq.{content_id}",
                "status": "eq.visible", "limit": "1",
            })
            if not root_rows or root_rows[0].get("parent_comment_id"):
                raise HTTPException(409, detail={"code": "COMMENT_THREAD_INVALID", "message": "Struktur percakapan komentar tidak valid."})
            payload.parent_comment_id = root_id
            parent = root_rows[0]
    rows = await _server_db("POST", "content_comments", params={"select": "id,content_id,actor_user_id,body,status,parent_comment_id,created_at,updated_at"},
        body={"content_id": str(content_id), "actor_user_id": str(user["id"]), "body": body,
              "parent_comment_id": str(payload.parent_comment_id) if payload.parent_comment_id else None,
              "status": "visible"}, prefer="return=representation")
    if not rows: raise HTTPException(409, detail={"code": "COMMENT_NOT_RECORDED", "message": "Komentar tidak dapat disimpan."})
    comment = rows[0]
    comment_id = str(comment["id"])
    recipient_id = str(parent.get("actor_user_id")) if parent else str(content["owner_id"])
    if recipient_id != str(user["id"]):
        await _enqueue_social_notification(
            recipient_id,
            f"feed_comment:{comment_id}",
            "Balasan baru pada komentar Anda" if parent else "Komentar baru di konten Anda",
            "Ada balasan baru pada percakapan Anda." if parent else "Ada komentar baru pada konten Anda.",
            {"type": "feed_comment_reply" if parent else "feed_comment",
             "content_id": str(content_id), "comment_id": comment_id,
             "parent_comment_id": str(payload.parent_comment_id) if payload.parent_comment_id else None},
        )
    mentions = await _server_db("GET", "content_mentions", params={
        "select": "mentioned_user_id", "comment_id": f"eq.{comment_id}", "limit": "100",
    })
    mention_ids = sorted({str(item["mentioned_user_id"]) for item in (mentions or [])})
    for mentioned_user_id in mention_ids:
        if mentioned_user_id == str(user["id"]) or mentioned_user_id == str(content["owner_id"]):
            continue
        await _enqueue_social_notification(
            mentioned_user_id,
            f"feed_comment_mention:{comment_id}:{mentioned_user_id}",
            "Anda disebut dalam komentar",
            "Seseorang menyebut Anda dalam komentar.",
            {"type": "feed_comment_mention", "content_id": str(content_id), "comment_id": comment_id},
        )
    return {"comment": comment, "mentions": mentions or []}

@router.delete("/v1/feed/comments/{comment_id}")
async def delete_comment(comment_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await _server_db("DELETE", "content_comments", params={"id": f"eq.{comment_id}", "actor_user_id": f"eq.{user['id']}", "select": "id"}, prefer="return=representation")
    if not rows: raise HTTPException(404, detail={"code": "COMMENT_NOT_FOUND", "message": "Komentar tidak ditemukan atau bukan milik Anda."})
    return {"removed": True}

@router.post("/v1/feed/{content_id}/share", status_code=201)
async def share_content(content_id: uuid.UUID, payload: ShareCreate,
                        user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    content = await _visible_content(content_id, str(user["id"]))
    if payload.share_target == "quote" and not (payload.quote_body and payload.quote_body.strip()):
        raise HTTPException(422, detail={"code": "QUOTE_BODY_REQUIRED", "message": "Teks kutipan wajib diisi."})
    if payload.share_target != "quote" and payload.quote_body is not None:
        raise HTTPException(422, detail={"code": "QUOTE_BODY_NOT_ALLOWED", "message": "Teks kutipan hanya berlaku untuk aksi quote."})
    rows = await _server_db("POST", "content_shares", params={"select": "id,content_id,actor_user_id,share_target,quote_body,created_at"},
        body={"content_id": str(content_id), "actor_user_id": str(user["id"]),
              "share_target": payload.share_target,
              "quote_body": payload.quote_body.strip() if payload.share_target == "quote" and payload.quote_body else None},
        prefer="return=representation")
    if not rows:
        raise HTTPException(409, detail={"code": "SHARE_NOT_RECORDED", "message": "Aktivitas berbagi tidak dapat dicatat."})
    if payload.share_target in {"repost", "quote"} and str(content["owner_id"]) != str(user["id"]):
        await _enqueue_social_notification(
            str(content["owner_id"]),
            f"feed_{payload.share_target}:{rows[0]['id']}",
            "Konten Anda di-repost" if payload.share_target == "repost" else "Konten Anda dikutip",
            "Seseorang membagikan ulang konten Anda." if payload.share_target == "repost" else "Seseorang mengutip konten Anda.",
            {"type": f"feed_{payload.share_target}", "content_id": str(content_id), "share_id": str(rows[0]["id"])},
        )
    return {"share": rows[0], "share_url": "https://allpha.web.id/feed?content=" + str(content_id)}

@router.get("/v1/feed/item/{content_id}")
async def get_shared_feed_item(content_id: uuid.UUID, user: dict[str, Any] | None = Depends(optional_current_user)) -> dict[str, Any]:
    owner = str(user["id"]) if user else None
    if owner:
        item = await _visible_content(content_id, owner)
    else:
        rows = await _server_db("GET", "content_items", params={
            "select": FIELDS, "id": f"eq.{content_id}", "content_type": "not.eq.story",
            "status": "eq.published", "moderation_status": "eq.approved",
            "visibility": "eq.public", "published_at": f"lte.{_now().isoformat()}", "limit": "1",
        })
        if not rows:
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten publik tidak ditemukan atau tidak dapat diakses."})
        item = rows[0]
        public_profile = (await _profiles_for({str(item.get("owner_id") or "")})).get(str(item.get("owner_id")))
        if not public_profile or public_profile.get("visibility") != "public" or public_profile.get("account_status", "active") != "active":
            raise HTTPException(404, detail={"code": "FEED_CONTENT_NOT_FOUND", "message": "Konten publik tidak ditemukan atau tidak dapat diakses."})
        item["creator"] = {"username": public_profile.get("username"), "display_name": public_profile.get("display_name") or public_profile.get("username") or "Kreator", "avatar_url": public_profile.get("avatar_url")}
    creator_profile = (await _profiles_for({str(item.get("owner_id") or "")})).get(str(item.get("owner_id") or ""), {})
    item["creator"] = {"username": creator_profile.get("username"),
                       "display_name": creator_profile.get("display_name") or creator_profile.get("username") or "Kreator",
                       "avatar_url": creator_profile.get("avatar_url")}
    item["agent"] = await _agent_for_attributed_content(item)
    item["author_type"] = "agent" if item["agent"] else "human"
    cid = str(content_id)
    reactions = await _server_db("GET", "content_reactions", params={"select": "actor_user_id,reaction", "content_id": f"eq.{cid}", "limit": "5000"})
    comments = await _server_db("GET", "content_comments", params={"select": "id", "content_id": f"eq.{cid}", "status": "eq.visible", "limit": "5000"})
    saves = await _server_db("GET", "content_saves", params={"select": "actor_user_id", "content_id": f"eq.{cid}", "limit": "5000"})
    shares = await _server_db("GET", "content_shares", params={"select": "id", "content_id": f"eq.{cid}", "limit": "5000"})
    media = await _server_db("GET", "content_media", params={"select": MEDIA_FIELDS, "content_id": f"eq.{cid}",
        "status": "eq.ready", "scan_status": "eq.clean", "order": "created_at.asc", "limit": "50"})
    media_items = []
    for row in media or []:
        if not _public_media_ready(row):
            continue
        projected = await _media_preview_projection(row)
        media_item = {key: value for key, value in projected.items() if key != "storage_path"}
        media_items.append(media_item)
    viewer_reaction = next((str(row.get("reaction") or "like") for row in reactions or [] if owner and str(row.get("actor_user_id")) == owner), None)
    item["engagement"] = {"likes": len(reactions or []), "comments": len(comments or []), "saves": len(saves or []), "shares": len(shares or [])}
    item["viewer_reaction"] = viewer_reaction
    item["saved"] = bool(owner and any(str(row.get("actor_user_id")) == owner for row in saves or []))
    item["media"] = media_items
    item["ranking_signals"] = ["shared_link"]
    return {"item": item}

@router.post("/v1/feed/{content_id}/report", status_code=201)
async def report_content(content_id: uuid.UUID, payload: ReportCreate, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _visible_content(content_id, str(user["id"]))
    existing = await _server_db("GET", "content_reports", params={"select": "id", "content_id": f"eq.{content_id}",
        "reporter_user_id": f"eq.{user['id']}", "status": "eq.pending", "limit": "1"})
    if existing: raise HTTPException(409, detail={"code": "REPORT_ALREADY_PENDING", "message": "Laporan konten ini masih menunggu peninjauan."})
    rows = await _server_db("POST", "content_reports", params={"select": "id,content_id,reporter_user_id,reason,status,created_at"},
        body={"content_id": str(content_id), "reporter_user_id": str(user["id"]), "reason": payload.reason,
              "details": (payload.details or "").strip() or None, "status": "pending"}, prefer="return=representation")
    if not rows: raise HTTPException(409, detail={"code": "REPORT_NOT_RECORDED", "message": "Laporan tidak dapat disimpan."})
    return {"report": rows[0]}

@router.post("/v1/feed/{content_id}/impression", status_code=202)
async def record_feed_impression(
    content_id: uuid.UUID,
    payload: ImpressionWrite,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Record a delivered feed impression or an explicit open/view event idempotently."""
    viewer_id = str(user["id"])
    await _visible_content(content_id, viewer_id)
    rows = await _server_db("POST", "feed_impressions", params={
        "on_conflict": "viewer_user_id,content_id,impression_key",
        "select": "id,event_type,created_at",
    }, body={
        "viewer_user_id": viewer_id,
        "content_id": str(content_id),
        "impression_key": payload.impression_key,
        "event_type": payload.event_type,
        "feed_mode": payload.feed_mode,
        "position": payload.position,
        "ranking_version": payload.ranking_version,
    }, prefer="resolution=merge-duplicates,return=representation")
    item = rows[0] if rows else {}
    return {"recorded": True, "event": item, "semantics": "client_delivery" if payload.event_type == "impression" else "explicit_open"}


@router.post("/v1/feed/{content_id}/feedback", status_code=201)
async def record_feed_feedback(
    content_id: uuid.UUID,
    payload: FeedbackWrite,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Persist viewer-owned negative feedback; never count it as public engagement."""
    viewer_id = str(user["id"])
    content = await _visible_content(content_id, viewer_id)
    rows = await _server_db("POST", "feed_feedback", params={
        "on_conflict": "viewer_user_id,content_id,feedback_type",
        "select": "id,content_id,feedback_type,status,created_at",
    }, body={
        "viewer_user_id": viewer_id,
        "content_id": str(content_id),
        "target_owner_id": str(content["owner_id"]),
        "feedback_type": payload.feedback_type,
        "status": "active",
    }, prefer="resolution=merge-duplicates,return=representation")
    return {"feedback": rows[0] if rows else None, "applied": True}


@router.delete("/v1/feed/{content_id}/feedback")
async def retract_feed_feedback(
    content_id: uuid.UUID,
    feedback_type: Literal["not_interested", "hide_creator"] = Query(...),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    viewer_id = str(user["id"])
    await _visible_content(content_id, viewer_id)
    rows = await _server_db("PATCH", "feed_feedback", params={
        "viewer_user_id": f"eq.{viewer_id}", "content_id": f"eq.{content_id}",
        "feedback_type": f"eq.{feedback_type}", "status": "eq.active",
        "select": "id,content_id,feedback_type,status",
    }, body={"status": "retracted"}, prefer="return=representation")
    return {"retracted": bool(rows), "feedback": rows[0] if rows else None}


@router.get("/v1/feed/preferences")
async def get_preferences(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await _server_db("GET", "feed_preferences", params={"select": "personalization_enabled,ranking_mode,updated_at", "user_id": f"eq.{user['id']}", "limit": "1"})
    return {"preferences": rows[0] if rows else {"personalization_enabled": True, "ranking_mode": "for_you"}}

@router.put("/v1/feed/preferences")
async def set_preferences(payload: PreferencesWrite, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await _server_db("POST", "feed_preferences", params={"on_conflict": "user_id", "select": "user_id,personalization_enabled,ranking_mode,updated_at"},
        body={"user_id": str(user["id"]), "personalization_enabled": payload.personalization_enabled, "ranking_mode": payload.ranking_mode},
        prefer="resolution=merge-duplicates,return=representation")
    if not rows: raise HTTPException(409, detail={"code": "FEED_PREFERENCES_NOT_SAVED", "message": "Preferensi feed tidak dapat disimpan."})
    return {"preferences": rows[0]}

@router.get("/v1/admin/content-reports", tags=["content-moderation"])
async def list_content_reports(user: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    rows = await _server_db("GET", "content_reports", params={"select": "id,content_id,reporter_user_id,reason,details,status,created_at",
        "status": "eq.pending", "order": "created_at.asc", "limit": "100"})
    reports = rows or []; ids = list(dict.fromkeys(str(r["content_id"]) for r in reports)); by_id = {}
    if ids:
        content = await _server_db("GET", "content_items", params={"select": FIELDS, "id": f"in.({','.join(ids)})", "limit": str(len(ids))})
        by_id = {str(r["id"]): r for r in (content or [])}
        media_rows = await _server_db("GET", "content_media", params={
            "select": MEDIA_FIELDS, "content_id": f"in.({','.join(ids)})",
            "status": "eq.ready", "scan_status": "eq.clean", "order": "created_at.asc", "limit": str(min(500, len(ids) * 5)),
        })
        media_by_id: dict[str, list[dict[str, Any]]] = {}
        for media_row in media_rows or []:
            if not _public_media_ready(media_row):
                continue
            projected = await _media_preview_projection(media_row)
            media_item = {key: value for key, value in projected.items() if key != "storage_path"}
            media_by_id.setdefault(str(media_row["content_id"]), []).append(media_item)
        for content_id, item in by_id.items():
            item["media"] = media_by_id.get(content_id, [])
    return {"items": [{**r, "content": by_id.get(str(r["content_id"]))} for r in reports]}

@router.post("/v1/admin/content-reports/{report_id}/review")
async def review_content_report(report_id: uuid.UUID, payload: ReportReview, request: Request,
    user: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    reports = await _server_db("GET", "content_reports", params={"select": "id,content_id,status", "id": f"eq.{report_id}", "status": "eq.pending", "limit": "1"})
    if not reports: raise HTTPException(404, detail={"code": "CONTENT_REPORT_NOT_FOUND", "message": "Laporan tidak ditemukan atau sudah ditinjau."})
    report = reports[0]
    await write_operator_audit(request, actor_user_id=str(user["id"]), action="content.report.review", outcome="attempted",
        resource_type="content_report", resource_id=str(report_id), metadata={"decision": payload.decision, "reason": payload.reason, "content_id": str(report["content_id"])})
    if payload.decision == "hide_content":
        content_rows = await _server_db("GET", "content_items", params={"select": FIELDS, "id": f"eq.{report['content_id']}",
            "status": "eq.published", "moderation_status": "eq.approved", "visibility": "in.(public,followers)", "limit": "1"})
        if content_rows:
            item = content_rows[0]
            changed = await _server_db("PATCH", "content_items", params={"id": f"eq.{item['id']}", "version": f"eq.{item['version']}",
                "status": "eq.published", "moderation_status": "eq.approved", "select": FIELDS},
                body={"status": "archived", "moderation_status": "removed", "version": int(item["version"]) + 1}, prefer="return=representation")
            if not changed: raise HTTPException(409, detail={"code": "CONTENT_CHANGED_DURING_REVIEW", "message": "Konten berubah; muat ulang antrean laporan."})
    reviewed = await _server_db("PATCH", "content_reports", params={"id": f"eq.{report_id}", "status": "eq.pending", "select": "id,status"},
        body={"status": "actioned" if payload.decision == "hide_content" else "dismissed", "reviewed_by": str(user["id"]),
              "review_reason": payload.reason, "reviewed_at": _now().isoformat()}, prefer="return=representation")
    if not reviewed: raise HTTPException(409, detail={"code": "REPORT_REVIEW_CONFLICT", "message": "Laporan sudah ditinjau oleh operator lain."})
    await write_operator_audit(request, actor_user_id=str(user["id"]), action="content.report.review", outcome="succeeded",
        resource_type="content_report", resource_id=str(report_id), metadata={"decision": payload.decision, "reason": payload.reason, "content_id": str(report["content_id"])})
    return {"report": reviewed[0], "content_hidden": payload.decision == "hide_content"}
