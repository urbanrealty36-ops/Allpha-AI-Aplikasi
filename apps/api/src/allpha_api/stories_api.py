"""ENG-P16 Stories/Moments lifecycle built on the canonical content registry."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from allpha_api.auth import current_user, optional_current_user, service_db_request
from allpha_api.content_api import MEDIA_FIELDS, _server_db, _media_preview_projection, _storage
from allpha_api.feed_api import _edges, _enqueue_social_notification

router = APIRouter(prefix="/v1/stories", tags=["stories"])
STORY_FIELDS = (
    "id,owner_id,content_type,body,visibility,status,moderation_status,version,"
    "created_at,updated_at,published_at,expires_at,provenance"
)
MAX_TTL_HOURS = 168


class StoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(default="", max_length=2000)
    visibility: Literal["public", "followers", "private"] = "public"
    expires_after_hours: int = Field(default=24, ge=1, le=MAX_TTL_HOURS)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _human_key(item: dict[str, Any]) -> str:
    return "human:" + str(item.get("owner_id") or "")


async def _attach_media(items: list[dict[str, Any]], *, owner_id: str | None = None) -> list[dict[str, Any]]:
    if not items:
        return []
    ids = [str(item["id"]) for item in items]
    params: dict[str, str] = {
        "select": MEDIA_FIELDS,
        "content_id": f"in.({','.join(ids)})",
        "status": "in.(uploaded,ready)",
        "order": "created_at.asc",
        "limit": str(min(500, len(ids) * 10)),
    }
    if owner_id is not None:
        params["owner_id"] = f"eq.{owner_id}"
    media = await _server_db("GET", "content_media", params=params)
    by_content: dict[str, list[dict[str, Any]]] = {}
    allowed_ids = set(ids)
    for row in media or []:
        content_id = str(row.get("content_id"))
        if content_id not in allowed_ids:
            continue
        # Storage paths are private implementation details; expose only the
        # short-lived signed preview issued by the canonical media service.
        projected = await _media_preview_projection(row)
        media_item = {key: value for key, value in projected.items() if key != "storage_path"}
        by_content.setdefault(content_id, []).append(media_item)
    return [{**item, "media": by_content.get(str(item["id"]), [])} for item in items]


def _validated_story_storage_path(storage_path: str, owner_id: str) -> str:
    parts = storage_path.split("/") if isinstance(storage_path, str) else []
    if (
        not owner_id or not storage_path or storage_path != storage_path.strip()
        or storage_path.startswith("/") or "\\" in storage_path
        or any(part in ("", ".", "..") for part in parts) or parts[0] != owner_id
    ):
        raise HTTPException(409, detail={"code": "STORY_MEDIA_STORAGE_IDENTITY_INVALID", "message": "Identitas media Story tidak valid."})
    return storage_path


async def _cleanup_story_media(
    content_id: str, owner_id: str | None = None, *,
    media_id: str | None = None, detailed: bool = False,
) -> int | dict[str, int]:
    """Queue provider deletes or safely remove legacy objects; never delete Cloudinary metadata early."""
    params: dict[str, str] = {
        "select": "id,owner_id,storage_path,status,provider_public_id,provider_asset_id,derivatives",
        "content_id": f"eq.{content_id}",
        "status": "in.(uploaded,ready,processing,failed,deleting,deleted)",
        "limit": "100",
    }
    if owner_id is not None:
        params["owner_id"] = f"eq.{owner_id}"
    if media_id is not None:
        params["id"] = f"eq.{media_id}"
    media = await _server_db("GET", "content_media", params=params)
    stats = {"deleted": 0, "queued": 0, "blocked": 0, "failed": 0, "concurrent": 0}
    for item in media or []:
        if item.get("provider_public_id") or item.get("provider_asset_id"):
            result = await service_db_request(
                "request_cloudinary_content_media_delete",
                body={"p_media_id": str(item["id"]), "p_owner_id": str(item["owner_id"])},
            )
            outcome = result.get("outcome") if isinstance(result, dict) else None
            if outcome in {"queued", "already_queued"}:
                stats["queued"] += 1
            elif outcome == "already_deleted":
                provider_media = result.get("media") if isinstance(result, dict) else None
                if (
                    isinstance(provider_media, dict)
                    and provider_media.get("status") == "deleted"
                    and provider_media.get("provider_delete_state") == "deleted"
                    and provider_media.get("provider_deleted_at")
                ):
                    rows = await _server_db("DELETE", "content_media", params={
                        "id": f"eq.{item['id']}", "owner_id": f"eq.{item['owner_id']}",
                        "status": "eq.deleted", "provider_delete_state": "eq.deleted", "select": "id",
                    }, prefer="return=representation")
                    if rows:
                        stats["deleted"] += 1
                    else:
                        stats["concurrent"] += 1
                else:
                    stats["blocked"] += 1
            elif outcome == "media_not_found":
                stats["deleted"] += 1
            else:
                stats["blocked"] += 1
            continue

        owner = str(item["owner_id"])
        marked = item
        if item.get("status") != "deleting":
            rows = await _server_db("PATCH", "content_media", params={
                "id": f"eq.{item['id']}", "owner_id": f"eq.{owner}",
                "status": f"eq.{item['status']}", "select": "id,owner_id,storage_path,status,derivatives",
            }, body={"status": "deleting"}, prefer="return=representation")
            if not rows:
                stats["concurrent"] += 1
                continue
            marked = rows[0]
        original = _validated_story_storage_path(str(marked.get("storage_path") or ""), owner)
        try:
            await _storage("DELETE", f"content-media/{original}")
        except HTTPException as exc:
            if exc.status_code != 404:
                stats["failed"] += 1
                continue
        derivative_failed = False
        for derivative in marked.get("derivatives") or []:
            path = derivative.get("storage_path") if isinstance(derivative, dict) else None
            if not path:
                continue
            safe_path = _validated_story_storage_path(str(path), owner)
            try:
                await _storage("DELETE", f"content-media/{safe_path}")
            except HTTPException as exc:
                if exc.status_code != 404:
                    derivative_failed = True
                    break
        if derivative_failed:
            stats["failed"] += 1
            continue
        rows = await _server_db("DELETE", "content_media", params={
            "id": f"eq.{marked['id']}", "owner_id": f"eq.{owner}",
            "status": "eq.deleting", "select": "id",
        }, prefer="return=representation")
        if rows:
            stats["deleted"] += 1
        else:
            still_present = await _server_db("GET", "content_media", params={
                "select": "id", "id": f"eq.{marked['id']}", "owner_id": f"eq.{owner}", "limit": "1",
            })
            if still_present:
                stats["failed"] += 1
            else:
                stats["deleted"] += 1
    return stats if detailed else stats["deleted"] + stats["queued"]


async def _cleanup_pending_story_media() -> int:
    """Retry media cleanup left in deleting state by an earlier interrupted request."""
    pending = await _server_db("GET", "content_media", params={
        "select": "id,content_id,owner_id",
        "status": "eq.deleting",
        "limit": "100",
    })
    deleted = 0
    for item in pending or []:
        parent = await _server_db("GET", "content_items", params={
            "select": "id,content_type,status",
            "id": f"eq.{item['content_id']}",
            "content_type": "eq.story",
            "status": "in.(archived,deleted)",
            "limit": "1",
        })
        if parent:
            deleted += await _cleanup_story_media(str(item["content_id"]), str(item["owner_id"]))
    return deleted


async def _expire_due_stories() -> int:
    """Hide expired stories immediately at read time and archive their lifecycle state."""
    now = _now().isoformat()
    expired = await _server_db("GET", "content_items", params={
        "select": "id,version",
        "content_type": "eq.story",
        "status": "eq.published",
        "moderation_status": "eq.approved",
        "expires_at": f"lte.{now}",
        "limit": "200",
    })
    changed = 0
    for row in expired or []:
        rows = await _server_db("PATCH", "content_items", params={
            "id": f"eq.{row['id']}",
            "content_type": "eq.story",
            "status": "eq.published",
            "moderation_status": "eq.approved",
            "expires_at": f"lte.{now}",
            "version": f"eq.{row['version']}",
            "select": "id",
        }, body={
            "status": "archived",
            "version": int(row["version"]) + 1,
        }, prefer="return=representation")
        if rows:
            changed += len(rows)
            await _cleanup_story_media(str(row["id"]))
    await _cleanup_pending_story_media()
    return changed


@router.post("", status_code=201)
async def create_story(
    payload: StoryCreate,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if not payload.body.strip():
        # Media-only stories are created with a minimal body so the existing content
        # and private-media lifecycle can be reused without a second registry.
        body = ""
    else:
        body = payload.body.strip()
    row = {
        "owner_id": str(user["id"]),
        "content_type": "story",
        "body": body,
        "visibility": payload.visibility,
        "status": "draft",
        "moderation_status": "not_submitted",
        "version": 1,
        "provenance": {
            "stories": {
                "expires_after_hours": payload.expires_after_hours,
                "created_via": "eng-p16",
            }
        },
    }
    created = await _server_db("POST", "content_items", body=row, prefer="return=representation")
    if not created:
        raise HTTPException(503, detail={"code": "STORY_CREATE_FAILED", "message": "Story belum dapat disimpan."})
    return {
        "item": created[0],
        "next_action": "Tambahkan media bila diperlukan, lalu kirim melalui /v1/content/{id}/publish untuk moderasi.",
    }


@router.get("")
async def list_active_stories(
    request: Request,
    limit: int = Query(default=30, ge=1, le=100),
    user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    now = _now()
    # Guest reads filter expires_at at query time; do not let anonymous traffic trigger cleanup writes.
    if user:
        await _expire_due_stories()
    rows = await _server_db("GET", "content_items", params={
        "select": STORY_FIELDS,
        "content_type": "eq.story",
        "status": "eq.published",
        "moderation_status": "eq.approved",
        "visibility": "eq.public" if user is None else "in.(public,followers)",
        "expires_at": f"gt.{now.isoformat()}",
        "published_at": f"lte.{now.isoformat()}",
        "order": "published_at.desc,id.desc",
        "limit": str(min(1000, limit * 20)),
    })
    owner_ids = sorted({str(item.get("owner_id")) for item in (rows or []) if item.get("owner_id")})
    profiles = await _server_db("GET", "profiles", params={
        "select": "id,username,display_name,avatar_url,visibility",
        "id": f"in.({','.join(owner_ids)})", "limit": str(min(1000, len(owner_ids))),
    }) if owner_ids else []
    profiles_by_id = {str(profile.get("id")): profile for profile in (profiles or [])}
    if user:
        followed, hidden = await _edges(str(user["id"]))
        # _edges() returns canonical graph node keys ("human:<id>"), never raw IDs.
        viewer_id = str(user["id"])
        visible = [
            item for item in (rows or [])
            if _human_key(item) not in hidden
            and (
                str(item.get("owner_id")) == viewer_id
                or (item.get("visibility") == "public" and (
                    profiles_by_id.get(str(item.get("owner_id")), {}).get("visibility") == "public"
                    or _human_key(item) in followed
                ))
                or (item.get("visibility") == "followers" and _human_key(item) in followed)
            )
        ][:limit]
    else:
        # Anonymous discovery is strictly public and public-profile-only.
        visible = [
            item for item in (rows or [])
            if item.get("visibility") == "public"
            and profiles_by_id.get(str(item.get("owner_id")), {}).get("visibility") == "public"
        ][:limit]
    items = await _attach_media(visible)
    for item in items:
        # Provenance is lifecycle/audit metadata, not part of a public Story payload.
        item.pop("provenance", None)
        creator = profiles_by_id.get(str(item.get("owner_id")), {})
        item["creator"] = {
            "username": creator.get("username"),
            "display_name": creator.get("display_name") or creator.get("username") or "Kreator",
            "avatar_url": creator.get("avatar_url"),
        }
        item["discovery_group"] = (
            "own" if user and str(item.get("owner_id")) == str(user["id"])
            else "following" if user and _human_key(item) in followed
            else "suggested_public"
        )
    if user and items:
        await _attach_viewer_engagement(items, str(user["id"]))
    return {"items": items, "server_time": now.isoformat(), "media_preview_expires_in": 300}


@router.get("/mine")
async def list_my_stories(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    now = _now()
    await _expire_due_stories()
    rows = await _server_db("GET", "content_items", params={
        "select": STORY_FIELDS,
        "owner_id": f"eq.{user['id']}",
        "content_type": "eq.story",
        "status": "in.(draft,review,published,failed,archived)",
        "order": "created_at.desc",
        "limit": str(limit),
    })
    items = await _attach_media(rows or [], owner_id=str(user["id"]))
    return {
        "items": items,
        "server_time": now.isoformat(),
        "media_preview_expires_in": 300,
    }


@router.delete("/{story_id}")
async def archive_my_story(
    story_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    rows = await _server_db("GET", "content_items", params={
        "select": STORY_FIELDS,
        "id": f"eq.{story_id}",
        "owner_id": f"eq.{user['id']}",
        "content_type": "eq.story",
        "status": "not.in.(archived,deleted)",
        "limit": "1",
    })
    if not rows:
        raise HTTPException(404, detail={"code": "STORY_NOT_FOUND", "message": "Story tidak ditemukan."})
    item = rows[0]
    updated = await _server_db("PATCH", "content_items", params={
        "id": f"eq.{story_id}",
        "owner_id": f"eq.{user['id']}",
        "content_type": "eq.story",
        "status": f"eq.{item['status']}",
        "version": f"eq.{item['version']}",
        "select": STORY_FIELDS,
    }, body={
        "status": "archived",
        "expires_at": _now().isoformat(),
        "version": int(item["version"]) + 1,
    }, prefer="return=representation")
    if not updated:
        raise HTTPException(409, detail={"code": "STORY_UPDATE_CONFLICT", "message": "Story berubah; muat ulang sebelum mencoba lagi."})
    await _cleanup_story_media(str(story_id), str(user["id"]))
    return {"item": updated[0], "message": "Story diarsipkan; media legacy dibersihkan dan penghapusan Cloudinary dimasukkan ke lifecycle provider bila diperlukan."}


# ---------------------------------------------------------------------------
# ENG-P16 Story engagement: views, reactions and private replies.
# ---------------------------------------------------------------------------
STORY_REACTIONS = ("like", "love", "laugh", "wow", "sad", "fire")
STORY_REACTION_EMOJI = {"like": "👍", "love": "❤️", "laugh": "😂", "wow": "😮", "sad": "😢", "fire": "🔥"}


class StoryReactionWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reaction: Literal["like", "love", "laugh", "wow", "sad", "fire"]


class StoryReplyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=1000)


_STORY_NOT_FOUND = {"code": "STORY_NOT_FOUND", "message": "Story tidak ditemukan atau sudah kedaluwarsa."}


async def _visible_story(story_id: uuid.UUID, viewer_id: str) -> dict[str, Any]:
    """Re-apply the same lifecycle, expiry, visibility and block rules as the Story list."""
    now = _now().isoformat()
    rows = await _server_db("GET", "content_items", params={
        "select": STORY_FIELDS, "id": f"eq.{story_id}", "content_type": "eq.story",
        "status": "eq.published", "moderation_status": "eq.approved",
        "visibility": "in.(public,followers)", "expires_at": f"gt.{now}",
        "published_at": f"lte.{now}", "limit": "1",
    })
    if not rows:
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    story = rows[0]
    owner_id = str(story.get("owner_id") or "")
    if owner_id == viewer_id:
        return story
    profiles = await _server_db("GET", "profiles", params={
        "select": "id,visibility,account_status", "id": f"eq.{owner_id}", "limit": "1",
    })
    profile = profiles[0] if profiles else None
    if not profile or profile.get("account_status", "active") != "active":
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    followed, hidden = await _edges(viewer_id)
    key = _human_key(story)
    if key in hidden:
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    if story.get("visibility") == "followers" and key not in followed:
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    if story.get("visibility") == "public" and profile.get("visibility") != "public" and key not in followed:
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    return story


async def _attach_viewer_engagement(items: list[dict[str, Any]], viewer_id: str) -> None:
    ids = [str(item["id"]) for item in items]
    in_ids = f"in.({','.join(ids)})"
    views = await _server_db("GET", "story_views", params={
        "select": "story_id", "story_id": in_ids, "viewer_user_id": f"eq.{viewer_id}", "limit": str(len(ids)),
    })
    reactions = await _server_db("GET", "story_reactions", params={
        "select": "story_id,reaction", "story_id": in_ids, "actor_user_id": f"eq.{viewer_id}", "limit": str(len(ids)),
    })
    seen = {str(row.get("story_id")) for row in (views or [])}
    reaction_by_id = {str(row.get("story_id")): row.get("reaction") for row in (reactions or [])}
    own_ids = [str(item["id"]) for item in items if str(item.get("owner_id")) == viewer_id]
    view_counts: dict[str, int] = {}
    if own_ids:
        own_views = await _server_db("GET", "story_views", params={
            "select": "story_id", "story_id": f"in.({','.join(own_ids)})", "limit": "5000",
        })
        for row in own_views or []:
            sid = str(row.get("story_id"))
            view_counts[sid] = view_counts.get(sid, 0) + 1
    for item in items:
        sid = str(item["id"])
        item["viewer_seen"] = sid in seen or str(item.get("owner_id")) == viewer_id
        item["viewer_reaction"] = reaction_by_id.get(sid)
        if sid in own_ids:
            item["view_count"] = view_counts.get(sid, 0)


@router.post("/{story_id}/view")
async def record_story_view(story_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    viewer_id = str(user["id"])
    story = await _visible_story(story_id, viewer_id)
    if str(story.get("owner_id")) == viewer_id:
        return {"recorded": False, "reason": "owner_view"}
    await _server_db("POST", "story_views", params={"on_conflict": "story_id,viewer_user_id"}, body={
        "story_id": str(story_id), "viewer_user_id": viewer_id, "last_viewed_at": _now().isoformat(),
    }, prefer="resolution=merge-duplicates,return=minimal")
    return {"recorded": True}


@router.put("/{story_id}/reaction")
async def react_to_story(story_id: uuid.UUID, payload: StoryReactionWrite,
                         user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    viewer_id = str(user["id"])
    story = await _visible_story(story_id, viewer_id)
    owner_id = str(story.get("owner_id"))
    if owner_id == viewer_id:
        raise HTTPException(422, detail={"code": "SELF_REACTION_NOT_ALLOWED", "message": "Story sendiri tidak dapat diberi reaksi."})
    rows = await _server_db("POST", "story_reactions", params={
        "on_conflict": "story_id,actor_user_id", "select": "story_id,actor_user_id,reaction,updated_at",
    }, body={"story_id": str(story_id), "actor_user_id": viewer_id, "reaction": payload.reaction,
             "updated_at": _now().isoformat()}, prefer="resolution=merge-duplicates,return=representation")
    if not rows:
        raise HTTPException(409, detail={"code": "STORY_REACTION_NOT_RECORDED", "message": "Reaksi Story tidak dapat disimpan."})
    await _enqueue_social_notification(
        owner_id, f"story_reaction:{story_id}:{viewer_id}:{payload.reaction}",
        "Reaksi baru di Story Anda",
        f"Seseorang bereaksi {STORY_REACTION_EMOJI[payload.reaction]} pada Story Anda.",
        {"type": "story_reaction", "story_id": str(story_id), "reaction": payload.reaction},
    )
    return {"reaction": rows[0]}


@router.delete("/{story_id}/reaction")
async def remove_story_reaction(story_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    viewer_id = str(user["id"])
    await _visible_story(story_id, viewer_id)
    rows = await _server_db("DELETE", "story_reactions", params={
        "story_id": f"eq.{story_id}", "actor_user_id": f"eq.{viewer_id}", "select": "story_id",
    }, prefer="return=representation")
    return {"removed": bool(rows)}


@router.post("/{story_id}/replies", status_code=201)
async def reply_to_story(story_id: uuid.UUID, payload: StoryReplyCreate,
                         user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    viewer_id = str(user["id"])
    body = payload.body.strip()
    if not body:
        raise HTTPException(422, detail={"code": "STORY_REPLY_EMPTY", "message": "Balasan tidak boleh kosong."})
    story = await _visible_story(story_id, viewer_id)
    owner_id = str(story.get("owner_id"))
    if owner_id == viewer_id:
        raise HTTPException(422, detail={"code": "SELF_REPLY_NOT_ALLOWED", "message": "Story sendiri tidak dapat dibalas."})
    rows = await _server_db("POST", "story_replies", params={"select": "id,story_id,actor_user_id,body,created_at"},
                            body={"story_id": str(story_id), "actor_user_id": viewer_id, "body": body},
                            prefer="return=representation")
    if not rows:
        raise HTTPException(409, detail={"code": "STORY_REPLY_NOT_RECORDED", "message": "Balasan Story tidak dapat disimpan."})
    await _enqueue_social_notification(
        owner_id, f"story_reply:{rows[0]['id']}", "Balasan baru di Story Anda",
        body[:140], {"type": "story_reply", "story_id": str(story_id), "reply_id": str(rows[0]["id"])},
    )
    return {"reply": rows[0]}


@router.get("/{story_id}/activity")
async def get_story_activity(story_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """Owner-only viewers, reactions and replies; never exposed to other viewers."""
    owner_id = str(user["id"])
    rows = await _server_db("GET", "content_items", params={
        "select": "id,owner_id,status,expires_at", "id": f"eq.{story_id}", "owner_id": f"eq.{owner_id}",
        "content_type": "eq.story", "limit": "1",
    })
    if not rows:
        raise HTTPException(404, detail=_STORY_NOT_FOUND)
    views = await _server_db("GET", "story_views", params={
        "select": "viewer_user_id,first_viewed_at,last_viewed_at", "story_id": f"eq.{story_id}",
        "order": "last_viewed_at.desc", "limit": "500",
    }) or []
    reactions = await _server_db("GET", "story_reactions", params={
        "select": "actor_user_id,reaction,updated_at", "story_id": f"eq.{story_id}",
        "order": "updated_at.desc", "limit": "500",
    }) or []
    replies = await _server_db("GET", "story_replies", params={
        "select": "id,actor_user_id,body,created_at", "story_id": f"eq.{story_id}", "status": "eq.visible",
        "order": "created_at.desc", "limit": "200",
    }) or []
    actor_ids = sorted({str(r.get("viewer_user_id") or r.get("actor_user_id")) for r in [*views, *reactions, *replies]})
    profiles = await _server_db("GET", "profiles", params={
        "select": "id,username,display_name,avatar_url,account_status",
        "id": f"in.({','.join(actor_ids)})", "limit": str(len(actor_ids)),
    }) if actor_ids else []
    by_id = {str(p["id"]): p for p in (profiles or []) if p.get("account_status", "active") == "active"}

    def actor(uid: Any) -> dict[str, Any] | None:
        profile = by_id.get(str(uid))
        if not profile:
            return None
        return {"id": str(uid), "username": profile.get("username"),
                "display_name": profile.get("display_name") or profile.get("username"),
                "avatar_url": profile.get("avatar_url")}

    reaction_by_actor = {str(r["actor_user_id"]): r.get("reaction") for r in reactions}
    viewers = [
        {"user": actor(v["viewer_user_id"]), "last_viewed_at": v.get("last_viewed_at"),
         "reaction": reaction_by_actor.get(str(v["viewer_user_id"]))}
        for v in views if actor(v["viewer_user_id"])
    ]
    reaction_counts: dict[str, int] = {}
    for r in reactions:
        reaction_counts[str(r.get("reaction"))] = reaction_counts.get(str(r.get("reaction")), 0) + 1
    return {
        "story_id": str(story_id),
        "view_count": len(views),
        "viewers": viewers,
        "reaction_counts": reaction_counts,
        "replies": [{"id": str(r["id"]), "user": actor(r["actor_user_id"]), "body": r.get("body"),
                     "created_at": r.get("created_at")} for r in replies if actor(r["actor_user_id"])],
    }
