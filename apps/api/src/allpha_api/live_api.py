"""Live Stage collaboration API (ENG-P25 / ENG-P26).

FastAPI is the canonical control plane: sessions, roles, invitations, moderation, chat,
presence/reconnect, reports and recording consent are decided here and persisted through
transactional Supabase RPCs. Media is transported by LiveKit Cloud (ADR-WP10-001); this API
only issues short-lived role-scoped tokens, never proxies media frames, and keeps provider
credentials server-side.
"""
from __future__ import annotations

import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from allpha_api import live_livekit
from allpha_api.auth import current_user
from allpha_api.live_media_contract import MEDIA_CONTRACT_VERSION, LiveMediaRoom, LiveMediaRoomRequest
from allpha_api.operator_security import require_operator_scope, write_operator_audit

router = APIRouter(prefix="/v1/live", tags=["live-experience"])
operator_router = APIRouter(prefix="/v1/admin/live", tags=["live-experience-operations"])
_TIMEOUT = httpx.Timeout(10.0, connect=3.0)
_log = logging.getLogger("allpha.live")

ACTIVE_STATUSES = ("preparing", "live", "paused", "reconnecting")
TERMINAL_STATUSES = ("ended", "cancelled", "failed", "moderation_stopped")
PRESENCE_ONLINE_SECONDS = 45
MAX_ROOM_PARTICIPANTS = 500
SESSION_FIELDS = (
    "id,host_user_id,conversation_id,title,description,template,visibility,status,provider_key,media_state,"
    "recording_state,chat_enabled,chat_slow_mode_seconds,reactions_enabled,stage_state,host_last_seen_at,"
    "auto_reconnecting,reconnecting_since,moderation_reason,scheduled_at,started_at,ended_at,version,created_at,updated_at"
)
PARTICIPANT_FIELDS = (
    "id,user_id,participant_role,status,banned_at,chat_muted_until,media_publish_revoked,hand_raised,hand_raised_at,"
    "last_seen_at,recording_consent,recording_consent_at,joined_at,left_at,created_at"
)
Template = Literal[
    "podcast_studio", "talkshow", "presentation", "pitching_room", "news_stage", "product_marketing",
    "classroom", "mentor_room", "tutor_room", "interview_room", "analysis_room", "collaboration_room",
    "panel_discussion", "workshop", "community_event",
]
InviteRole = Literal["cohost", "speaker", "guest", "viewer", "moderator"]


# ------------------------------------------------------------------ schemas
class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LiveSessionCreate(_Strict):
    title: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=4000)
    template: Template = "presentation"
    visibility: Literal["public", "followers", "private"] = "public"
    scheduled_at: datetime | None = None
    chat_enabled: bool = True
    chat_slow_mode_seconds: int = Field(default=0, ge=0, le=300)
    reactions_enabled: bool = True
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveSessionSettings(_Strict):
    chat_enabled: bool | None = None
    chat_slow_mode_seconds: int | None = Field(default=None, ge=0, le=300)
    reactions_enabled: bool | None = None
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveParticipantInvite(_Strict):
    user_id: uuid.UUID
    role: InviteRole
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveInviteResponse(_Strict):
    accept: bool
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveRoleChange(_Strict):
    role: InviteRole
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveModeration(_Strict):
    action: Literal["remove", "ban", "unban", "mute_chat", "unmute_chat", "revoke_publish", "allow_publish"]
    duration_seconds: int | None = Field(default=None, ge=30, le=86400)
    reason: str = Field(default="", max_length=500)
    idempotency_key: str = Field(min_length=8, max_length=160)

    @model_validator(mode="after")
    def _duration(self) -> "LiveModeration":
        if self.action == "mute_chat" and self.duration_seconds is None:
            self.duration_seconds = 600
        return self


class LiveSessionTransition(_Strict):
    expected_version: int = Field(ge=1)
    next_status: Literal["preparing", "live", "paused", "reconnecting", "ended", "cancelled", "failed", "moderation_stopped"]
    reason: str = Field(default="", max_length=500)


class LiveRecordingConsent(_Strict):
    consent: bool
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveStageEventCreate(_Strict):
    event_type: Literal["stage_slide_changed", "stage_annotation_added", "stage_poll_created", "stage_qa_submitted", "stage_hand_raised", "stage_reaction_added"]
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str = Field(min_length=8, max_length=160)

    @model_validator(mode="after")
    def validate_interaction_payload(self) -> "LiveStageEventCreate":
        if self.event_type == "stage_hand_raised":
            if set(self.payload) != {"raised"} or not isinstance(self.payload.get("raised"), bool):
                raise ValueError("stage_hand_raised requires exactly one boolean 'raised' field")
        elif self.event_type == "stage_reaction_added":
            if set(self.payload) != {"reaction"} or self.payload.get("reaction") not in {"like", "clap", "heart", "laugh", "wow"}:
                raise ValueError("stage_reaction_added requires one supported reaction")
        elif self.event_type == "stage_qa_submitted":
            text = self.payload.get("text")
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= 500:
                raise ValueError("stage_qa_submitted requires text")
        elif self.event_type == "stage_slide_changed":
            number = self.payload.get("slide_number")
            if not isinstance(number, int) or isinstance(number, bool) or number < 0:
                raise ValueError("stage_slide_changed requires a non-negative slide_number")
        return self


class LiveParticipantRemoval(_Strict):
    reason: str = Field(default="host_removed_participant", min_length=3, max_length=500)
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveIdempotency(_Strict):
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveChatCreate(_Strict):
    body: str = Field(min_length=1, max_length=500)
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveChatHide(_Strict):
    reason: str = Field(default="", max_length=300)
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveReportCreate(_Strict):
    category: Literal["spam", "harassment", "hate", "violence", "sexual", "misinformation", "copyright", "other"]
    details: str = Field(default="", max_length=1000)
    target_user_id: uuid.UUID | None = None
    chat_message_id: uuid.UUID | None = None
    idempotency_key: str = Field(min_length=8, max_length=160)


class LiveSync(_Strict):
    after_event_seq: int = Field(default=0, ge=0)
    after_chat_seq: int = Field(default=0, ge=0)


class OperatorStop(_Strict):
    reason: str = Field(min_length=3, max_length=500)


class OperatorReportReview(_Strict):
    status: Literal["dismissed", "actioned"]


# ---------------------------------------------------------------- database
_KNOWN_ERRORS: dict[str, tuple[int, str]] = {
    "LIVE_MEDIA_PROVIDER_NOT_APPROVED": (409, "Ruang media LiveKit belum siap; siapkan media sebelum mulai siaran."),
    "LIVE_SESSION_HOST_REQUIRED": (403, "Tindakan ini hanya tersedia bagi host atau co-host sesi."),
    "LIVE_MODERATION_ROLE_REQUIRED": (403, "Tindakan ini memerlukan peran host, co-host, atau moderator."),
    "LIVE_SESSION_NOT_JOINABLE": (409, "Sesi tidak sedang menerima peserta."),
    "LIVE_SESSION_NOT_FOUND": (404, "Sesi Live tidak ditemukan."),
    "LIVE_SESSION_INVITE_REQUIRED": (403, "Sesi privat memerlukan undangan host."),
    "LIVE_SESSION_FOLLOW_REQUIRED": (403, "Ikuti host terlebih dahulu untuk bergabung ke sesi ini."),
    "LIVE_SESSION_VERSION_CONFLICT": (409, "Status sesi berubah; muat ulang sebelum mencoba lagi."),
    "LIVE_SESSION_TRANSITION_INVALID": (409, "Transisi status sesi tidak diizinkan."),
    "LIVE_SESSION_INPUT_INVALID": (422, "Data sesi Live tidak valid."),
    "LIVE_SESSION_IDEMPOTENCY_CONFLICT": (409, "Kunci idempotensi sudah dipakai untuk data berbeda."),
    "LIVE_IDEMPOTENCY_CONFLICT": (409, "Kunci idempotensi sudah dipakai untuk data berbeda."),
    "LIVE_PARTICIPANT_REMOVED": (403, "Akses ke sesi telah dicabut host."),
    "LIVE_PARTICIPANT_BANNED": (403, "Peserta ini diblokir dari sesi."),
    "LIVE_PARTICIPANT_ALREADY_JOINED": (409, "Pengguna sudah bergabung di sesi ini."),
    "LIVE_PARTICIPANT_NOT_FOUND": (404, "Peserta tidak ditemukan."),
    "LIVE_HOST_MUST_END_SESSION": (409, "Host harus mengakhiri sesi, bukan meninggalkannya."),
    "LIVE_HOST_CANNOT_BE_REMOVED": (403, "Host tidak dapat dikenai tindakan ini."),
    "LIVE_INVITATION_INVALID": (409, "Undangan tidak valid untuk status sesi saat ini."),
    "LIVE_MODERATION_ACTION_INVALID": (422, "Tindakan moderasi tidak valid."),
    "LIVE_STAGE_PARTICIPANT_REQUIRED": (403, "Hanya peserta aktif yang dapat berinteraksi di Stage."),
    "LIVE_STAGE_ROLE_REQUIRED": (403, "Peran Anda tidak memiliki izin untuk aksi ini."),
    "LIVE_STAGE_EVENT_INVALID": (422, "Data interaksi Stage tidak valid."),
    "LIVE_STAGE_EVENT_DETAIL_KEY_DENIED": (422, "Data interaksi Stage tidak valid."),
    "LIVE_HAND_RAISE_PAYLOAD_INVALID": (422, "Payload angkat tangan tidak valid."),
    "LIVE_REACTION_PAYLOAD_INVALID": (422, "Jenis reaksi tidak didukung."),
    "LIVE_REACTIONS_DISABLED": (403, "Reaksi sedang dinonaktifkan host."),
    "LIVE_CHAT_DISABLED": (403, "Live chat sedang dinonaktifkan host."),
    "LIVE_CHAT_MUTED": (403, "Anda sedang dibisukan di live chat."),
    "LIVE_CHAT_SLOW_MODE": (429, "Slow mode aktif; tunggu sebentar sebelum mengirim pesan lagi."),
    "LIVE_CHAT_MESSAGE_INVALID": (422, "Pesan chat tidak valid."),
    "LIVE_CHAT_MESSAGE_NOT_FOUND": (404, "Pesan chat tidak ditemukan."),
    "LIVE_RECORDING_CONSENT_WINDOW_CLOSED": (409, "Persetujuan rekaman hanya dapat diubah saat sesi aktif."),
    "LIVE_MEDIA_ROOM_CONFLICT": (409, "Ruang media sesi tidak cocok."),
    "LIVE_REPORT_NOT_FOUND": (404, "Laporan tidak ditemukan."),
    "LIVE_IDEMPOTENCY_KEY_INVALID": (422, "Kunci idempotensi tidak valid."),
}


def _credentials() -> tuple[str, str]:
    base = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "") or os.getenv("SUPABASE_SECRET_KEY", "")
    if not base or not key:
        raise HTTPException(503, detail={"code": "LIVE_DATABASE_NOT_CONFIGURED", "message": "Live control plane belum terhubung ke database kanonis."})
    return base, key


async def _db(method: str, path: str, *, params: dict[str, str] | None = None,
              payload: Any = None, prefer: str | None = None) -> Any:
    base, key = _credentials()
    headers = {"apikey": key, "Authorization": f"Bearer {key}", "Accept": "application/json"}
    if payload is not None:
        headers["Content-Type"] = "application/json"
    if prefer:
        headers["Prefer"] = prefer
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            response = await client.request(method, f"{base}/rest/v1/{path}", params=params, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(503, detail={"code": "LIVE_DATABASE_UNAVAILABLE", "message": "Live control plane sementara tidak tersedia."}) from exc
    if response.status_code >= 400:
        raw = response.text
        for marker, (status, message) in _KNOWN_ERRORS.items():
            if marker in raw:
                raise HTTPException(status, detail={"code": marker, "message": message})
        raise HTTPException(503 if response.status_code >= 500 or response.status_code == 404 else 409,
                            detail={"code": "LIVE_PERSISTENCE_FAILED", "message": "Perubahan Live belum dapat dikonfirmasi."})
    if not response.content:
        return []
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(503, detail={"code": "LIVE_DATABASE_RESPONSE_INVALID", "message": "Respons database Live tidak valid."}) from exc


async def _rpc(name: str, payload: dict[str, Any]) -> dict[str, Any]:
    result = await _db("POST", f"rpc/{name}", payload=payload)
    if isinstance(result, list):
        result = result[0] if result else None
    if not isinstance(result, dict):
        raise HTTPException(503, detail={"code": "LIVE_RPC_OUTCOME_UNCONFIRMED", "message": "Hasil transaksi Live belum dapat dikonfirmasi."})
    return result


async def _load_session(session_id: uuid.UUID) -> dict[str, Any]:
    rows = await _db("GET", "live_sessions", params={"select": SESSION_FIELDS + ",provider_session_ref",
                                                     "id": f"eq.{session_id}", "limit": "1"})
    if not rows:
        raise HTTPException(404, detail={"code": "LIVE_SESSION_NOT_FOUND", "message": "Sesi Live tidak ditemukan."})
    return rows[0]


async def _my_participant(session_id: uuid.UUID, user_id: str) -> dict[str, Any] | None:
    rows = await _db("GET", "live_participants", params={
        "select": PARTICIPANT_FIELDS, "session_id": f"eq.{session_id}", "user_id": f"eq.{user_id}", "limit": "1",
    })
    return rows[0] if rows else None


async def _session_access(session_id: uuid.UUID, user_id: str) -> tuple[dict[str, Any], bool]:
    session = await _load_session(session_id)
    is_host = str(session.get("host_user_id")) == user_id
    if not is_host:
        me = await _my_participant(session_id, user_id)
        if not me or me.get("status") not in ("invited", "joined"):
            raise HTTPException(404, detail={"code": "LIVE_SESSION_NOT_FOUND", "message": "Sesi Live tidak ditemukan."})
    return session, is_host


async def _session_with_role(session_id: uuid.UUID, user_id: str) -> tuple[dict[str, Any], dict[str, Any] | None, str | None]:
    session = await _load_session(session_id)
    me = await _my_participant(session_id, user_id)
    role = None
    if str(session.get("host_user_id")) == user_id:
        role = "host"
    elif me and me.get("status") == "joined":
        role = str(me.get("participant_role"))
    return session, me, role


def _public_session(session: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in session.items() if k != "provider_session_ref"}


def _media_plane(session: dict[str, Any]) -> dict[str, Any]:
    configured = live_livekit.load_config() is not None
    room_ready = bool(session.get("provider_session_ref")) and session.get("media_state") in ("room_ready", "active")
    return {
        "provider": live_livekit.PROVIDER_KEY,
        "contract_version": MEDIA_CONTRACT_VERSION,
        "provider_approved": True,
        "status": ("not_configured" if not configured else "ready" if room_ready else str(session.get("media_state") or "none")),
        "media_state": session.get("media_state") or "none",
        "activation_allowed": configured,
        "publish_subscribe_tokens_available": configured and room_ready and session.get("status") in ACTIVE_STATUSES,
        "recording_provider_enabled": False,
        "reason": None if configured else "LIVEKIT_CREDENTIALS_NOT_CONFIGURED",
    }


async def _profiles(user_ids: list[str]) -> dict[str, dict[str, Any]]:
    ids = sorted({uid for uid in user_ids if uid})
    if not ids:
        return {}
    rows = await _db("GET", "profiles", params={"select": "id,username,display_name,avatar_url",
                                                "id": "in.(" + ",".join(ids) + ")", "limit": str(len(ids))})
    return {str(row["id"]): row for row in rows or []}


def _is_online(participant: dict[str, Any], now: datetime) -> bool:
    seen = participant.get("last_seen_at")
    if participant.get("status") != "joined" or not seen:
        return False
    try:
        stamp = datetime.fromisoformat(str(seen).replace("Z", "+00:00"))
    except ValueError:
        return False
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return now - stamp <= timedelta(seconds=PRESENCE_ONLINE_SECONDS)


async def _participants_view(session_id: uuid.UUID) -> list[dict[str, Any]]:
    rows = await _db("GET", "live_participants", params={
        "select": PARTICIPANT_FIELDS, "session_id": f"eq.{session_id}",
        "status": "in.(invited,joined)", "order": "created_at.asc", "limit": "500",
    }) or []
    profiles = await _profiles([str(row.get("user_id")) for row in rows])
    now = datetime.now(timezone.utc)
    return [{**row, "online": _is_online(row, now), "profile": profiles.get(str(row.get("user_id")))} for row in rows]


async def _livekit_best_effort(op: str, coro: Any) -> bool:
    try:
        await coro
        return True
    except live_livekit.LiveKitUnavailable as exc:
        _log.warning("livekit %s failed: %s", op, exc)
        return False


# --------------------------------------------------------------- sessions
@router.get("/media/status")
async def live_media_status(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    config = live_livekit.load_config()
    return {"provider": live_livekit.PROVIDER_KEY, "configured": config is not None,
            "server_url": config.ws_url if config else None, "contract_version": MEDIA_CONTRACT_VERSION}


@router.post("/sessions", status_code=201)
async def create_live_session(payload: LiveSessionCreate, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("create_live_session", {
        "p_host_user_id": str(user["id"]), "p_title": payload.title.strip(),
        "p_description": payload.description, "p_visibility": payload.visibility,
        "p_scheduled_at": payload.scheduled_at.isoformat() if payload.scheduled_at else None,
        "p_idempotency_key": payload.idempotency_key, "p_template": payload.template,
        "p_chat_enabled": payload.chat_enabled, "p_chat_slow_mode_seconds": payload.chat_slow_mode_seconds,
        "p_reactions_enabled": payload.reactions_enabled,
    })
    session = _public_session(result.get("session") or {})
    return {"outcome": result.get("outcome"), "session": session, "media_plane": _media_plane(session),
            "recording_provider_enabled": False}


@router.get("/sessions")
async def list_live_sessions(limit: int = Query(default=30, ge=1, le=100),
                             user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    user_id = str(user["id"])
    hosted = await _db("GET", "live_sessions", params={
        "select": SESSION_FIELDS, "host_user_id": f"eq.{user_id}", "order": "updated_at.desc", "limit": str(limit),
    })
    memberships = await _db("GET", "live_participants", params={
        "select": "session_id", "user_id": f"eq.{user_id}", "status": "in.(invited,joined)", "limit": str(limit),
    })
    ids = sorted({str(row.get("session_id")) for row in memberships or [] if row.get("session_id")})
    participant_sessions = []
    if ids:
        participant_sessions = await _db("GET", "live_sessions", params={
            "select": SESSION_FIELDS, "id": "in.(" + ",".join(ids) + ")", "order": "updated_at.desc", "limit": str(limit),
        })
    by_id = {str(row["id"]): row for row in [*(hosted or []), *(participant_sessions or [])]}
    items = sorted(by_id.values(), key=lambda row: str(row.get("updated_at") or ""), reverse=True)[:limit]
    return {"items": [{**item, "is_host": str(item.get("host_user_id")) == user_id, "media_plane": _media_plane(item),
                       "recording_provider_enabled": False} for item in items]}


@router.get("/discover")
async def discover_live_sessions(limit: int = Query(default=20, ge=1, le=50),
                                 user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await _db("GET", "live_sessions", params={
        "select": SESSION_FIELDS, "visibility": "eq.public",
        "status": "in.(planned,preparing,live,paused,reconnecting)",
        "order": "started_at.desc.nullslast,scheduled_at.asc.nullslast,created_at.desc", "limit": str(limit),
    }) or []
    ids = [str(row["id"]) for row in rows]
    online: dict[str, int] = {}
    if ids:
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=PRESENCE_ONLINE_SECONDS)).isoformat()
        present = await _db("GET", "live_participants", params={
            "select": "session_id", "session_id": "in.(" + ",".join(ids) + ")", "status": "eq.joined",
            "last_seen_at": f"gte.{cutoff}", "limit": "5000",
        }) or []
        for row in present:
            online[str(row["session_id"])] = online.get(str(row["session_id"]), 0) + 1
    hosts = await _profiles([str(row.get("host_user_id")) for row in rows])
    order = {"live": 0, "reconnecting": 1, "paused": 1, "preparing": 2, "planned": 3}
    rows.sort(key=lambda row: order.get(str(row.get("status")), 9))
    return {"items": [{**row, "online_count": online.get(str(row["id"]), 0),
                       "host": hosts.get(str(row.get("host_user_id")))} for row in rows]}


@router.get("/people")
async def search_live_invitees(q: str = Query(min_length=2, max_length=60),
                               user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """Find people to invite by username/display name (public, active profiles only)."""
    term = "".join(ch for ch in q.strip() if ch.isalnum() or ch in " ._-")[:60].strip()
    if len(term) < 2:
        raise HTTPException(422, detail={"code": "LIVE_PEOPLE_QUERY_INVALID", "message": "Masukkan minimal 2 karakter."})
    rows = await _db("GET", "profiles", params={
        "select": "id,username,display_name,avatar_url", "account_status": "eq.active", "visibility": "eq.public",
        "or": f"(username.ilike.*{term}*,display_name.ilike.*{term}*)", "id": f"neq.{user['id']}", "limit": "10",
    }) or []
    return {"items": rows}


@router.get("/invitations")
async def list_live_invitations(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await _db("GET", "live_participants", params={
        "select": "id,session_id,participant_role,invited_by,created_at", "user_id": f"eq.{user['id']}",
        "status": "eq.invited", "order": "created_at.desc", "limit": "50",
    }) or []
    ids = sorted({str(row["session_id"]) for row in rows})
    sessions: dict[str, dict[str, Any]] = {}
    if ids:
        found = await _db("GET", "live_sessions", params={
            "select": "id,title,template,status,scheduled_at,host_user_id",
            "id": "in.(" + ",".join(ids) + ")", "status": "in.(planned,preparing,live,paused,reconnecting)",
        }) or []
        sessions = {str(row["id"]): row for row in found}
    inviters = await _profiles([str(row.get("invited_by")) for row in rows])
    return {"items": [{**row, "session": sessions[str(row["session_id"])], "invited_by_profile": inviters.get(str(row.get("invited_by")))}
                      for row in rows if str(row["session_id"]) in sessions]}


@router.get("/sessions/{session_id}")
async def get_live_session(session_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    user_id = str(user["id"])
    session, me, role = await _session_with_role(session_id, user_id)
    is_member = role is not None or (me is not None and me.get("status") == "invited")
    host_profile = (await _profiles([str(session.get("host_user_id"))])).get(str(session.get("host_user_id")))
    if not is_member:
        if session.get("visibility") == "private":
            raise HTTPException(404, detail={"code": "LIVE_SESSION_NOT_FOUND", "message": "Sesi Live tidak ditemukan."})
        return {"session": _public_session(session), "participants": [], "is_host": False, "my_participant": me,
                "my_role": None, "host": host_profile, "preview": True, "media_plane": _media_plane(session),
                "recording_provider_enabled": False}
    return {"session": _public_session(session), "participants": await _participants_view(session_id),
            "is_host": role == "host", "my_participant": me, "my_role": role, "host": host_profile, "preview": False,
            "media_plane": _media_plane(session), "recording_provider_enabled": False}


@router.patch("/sessions/{session_id}/settings")
async def update_live_settings(session_id: uuid.UUID, payload: LiveSessionSettings,
                               user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("update_live_session_settings", {
        "p_session_id": str(session_id), "p_actor_user_id": str(user["id"]),
        "p_chat_enabled": payload.chat_enabled, "p_chat_slow_mode_seconds": payload.chat_slow_mode_seconds,
        "p_reactions_enabled": payload.reactions_enabled, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "session": _public_session(result.get("session") or {})}


# -------------------------------------------------- participants & invites
@router.post("/sessions/{session_id}/participants", status_code=201)
async def invite_live_participant(session_id: uuid.UUID, payload: LiveParticipantInvite,
                                  user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("invite_live_participant", {
        "p_session_id": str(session_id), "p_host_user_id": str(user["id"]),
        "p_user_id": str(payload.user_id), "p_role": payload.role, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "participant": result.get("participant")}


@router.post("/sessions/{session_id}/invitation")
async def respond_live_invitation(session_id: uuid.UUID, payload: LiveInviteResponse,
                                  user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("respond_live_invite", {
        "p_session_id": str(session_id), "p_user_id": str(user["id"]),
        "p_accept": payload.accept, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "participant": result.get("participant")}


@router.post("/sessions/{session_id}/participants/{participant_user_id}/role")
async def change_live_participant_role(session_id: uuid.UUID, participant_user_id: uuid.UUID, payload: LiveRoleChange,
                                       user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("change_live_participant_role", {
        "p_session_id": str(session_id), "p_actor_user_id": str(user["id"]),
        "p_user_id": str(participant_user_id), "p_role": payload.role, "p_idempotency_key": payload.idempotency_key,
    })
    participant = result.get("participant") or {}
    media_synced = await _sync_media_permission(session_id, participant)
    return {"outcome": result.get("outcome"), "participant": participant, "media_synced": media_synced}


async def _sync_media_permission(session_id: uuid.UUID, participant: dict[str, Any]) -> bool | None:
    config = live_livekit.load_config()
    if not config or not participant:
        return None
    session = await _load_session(session_id)
    room_ref = session.get("provider_session_ref")
    if not room_ref or session.get("media_state") not in ("room_ready", "active"):
        return None
    role = str(participant.get("participant_role"))
    can_publish = role in live_livekit.PUBLISH_ROLES and not participant.get("media_publish_revoked")
    return await _livekit_best_effort("update_participant", live_livekit.update_participant_permission(
        config, str(room_ref), str(participant.get("user_id")), can_publish=can_publish, role=role))


@router.post("/sessions/{session_id}/participants/{participant_user_id}/moderate")
async def moderate_live_participant(session_id: uuid.UUID, participant_user_id: uuid.UUID, payload: LiveModeration,
                                    user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("moderate_live_participant", {
        "p_session_id": str(session_id), "p_actor_user_id": str(user["id"]), "p_user_id": str(participant_user_id),
        "p_action": payload.action, "p_duration_seconds": payload.duration_seconds,
        "p_reason": payload.reason, "p_idempotency_key": payload.idempotency_key,
    })
    participant = result.get("participant") or {}
    media_synced: bool | None = None
    if payload.action in ("remove", "ban"):
        config = live_livekit.load_config()
        session = await _load_session(session_id)
        if config and session.get("provider_session_ref"):
            media_synced = await _livekit_best_effort("remove_participant", live_livekit.remove_participant(
                config, str(session["provider_session_ref"]), str(participant_user_id)))
    elif payload.action in ("revoke_publish", "allow_publish"):
        media_synced = await _sync_media_permission(session_id, participant)
    return {"outcome": result.get("outcome"), "action": payload.action, "participant": participant, "media_synced": media_synced}


@router.post("/sessions/{session_id}/participants/{participant_user_id}/remove")
async def remove_live_participant(session_id: uuid.UUID, participant_user_id: uuid.UUID, payload: LiveParticipantRemoval,
                                  user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return await moderate_live_participant(session_id, participant_user_id, LiveModeration(
        action="remove", reason=payload.reason, idempotency_key=payload.idempotency_key), user)


@router.post("/sessions/{session_id}/join")
async def join_live_session(session_id: uuid.UUID, payload: LiveIdempotency,
                            user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("join_live_session", {
        "p_session_id": str(session_id), "p_user_id": str(user["id"]), "p_idempotency_key": payload.idempotency_key,
    })
    session = await _load_session(session_id)
    return {"outcome": result.get("outcome"), "participant": result.get("participant"), "media_plane": _media_plane(session)}


@router.post("/sessions/{session_id}/leave")
async def leave_live_session(session_id: uuid.UUID, payload: LiveIdempotency,
                             user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("leave_live_session", {
        "p_session_id": str(session_id), "p_user_id": str(user["id"]), "p_idempotency_key": payload.idempotency_key,
    })
    config = live_livekit.load_config()
    session = await _load_session(session_id)
    if config and session.get("provider_session_ref"):
        await _livekit_best_effort("remove_participant", live_livekit.remove_participant(
            config, str(session["provider_session_ref"]), str(user["id"])))
    return {"outcome": result.get("outcome"), "participant": result.get("participant")}


# -------------------------------------------------------------- lifecycle
async def _ensure_media_room(session: dict[str, Any], host_user_id: str) -> dict[str, Any]:
    config = live_livekit.load_config()
    if config is None:
        raise HTTPException(503, detail={"code": "LIVE_MEDIA_PROVIDER_NOT_CONFIGURED",
                                         "message": "LiveKit belum dikonfigurasi di server; siaran audio/video belum dapat dimulai."})
    try:
        room = await live_livekit.create_room(config, LiveMediaRoomRequest(
            session_id=str(session["id"]), host_user_id=host_user_id, region="livekit-cloud",
            session_version=int(session.get("version") or 1), max_participants=MAX_ROOM_PARTICIPANTS))
    except live_livekit.LiveKitUnavailable as exc:
        raise HTTPException(503, detail={"code": "LIVE_MEDIA_PROVIDER_UNAVAILABLE",
                                         "message": "LiveKit tidak dapat dihubungi; coba lagi sebentar."}) from exc
    result = await _rpc("set_live_media_room", {
        "p_session_id": str(session["id"]), "p_actor_user_id": host_user_id,
        "p_provider_key": room.provider_key, "p_provider_session_ref": room.provider_session_ref,
    })
    return result.get("session") or session


@router.post("/sessions/{session_id}/transition")
async def transition_live_session(session_id: uuid.UUID, payload: LiveSessionTransition,
                                  user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    user_id = str(user["id"])
    session = await _load_session(session_id)
    if (payload.next_status == "live" and str(session.get("host_user_id")) == user_id
            and session.get("status") in ("preparing", "paused", "reconnecting")
            and (not session.get("provider_session_ref") or session.get("media_state") not in ("room_ready", "active"))):
        await _ensure_media_room(session, user_id)
    result = await _rpc("transition_live_session", {
        "p_session_id": str(session_id), "p_host_user_id": user_id,
        "p_expected_version": payload.expected_version, "p_next_status": payload.next_status, "p_reason": payload.reason,
    })
    updated = result.get("session") or {}
    if payload.next_status in TERMINAL_STATUSES:
        await _end_media_room(updated or session)
    return {"outcome": result.get("outcome"), "session": _public_session(updated), "media_plane": _media_plane(updated)}


async def _end_media_room(session: dict[str, Any]) -> None:
    config = live_livekit.load_config()
    ref = session.get("provider_session_ref")
    if config and ref:
        await _livekit_best_effort("end_room", live_livekit.end_room(config, str(ref)))


@router.post("/sessions/{session_id}/media-token")
async def issue_live_media_token(session_id: uuid.UUID, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    user_id = str(user["id"])
    config = live_livekit.load_config()
    if config is None:
        raise HTTPException(503, detail={"code": "LIVE_MEDIA_PROVIDER_NOT_CONFIGURED",
                                         "message": "LiveKit belum dikonfigurasi di server."})
    session, me, role = await _session_with_role(session_id, user_id)
    if role is None or me is None:
        raise HTTPException(403, detail={"code": "LIVE_STAGE_PARTICIPANT_REQUIRED", "message": "Bergabunglah ke sesi terlebih dahulu."})
    if session.get("status") not in ACTIVE_STATUSES or not session.get("provider_session_ref") \
            or session.get("media_state") not in ("room_ready", "active"):
        raise HTTPException(409, detail={"code": "LIVE_MEDIA_ROOM_NOT_READY", "message": "Ruang media belum dibuka host."})
    grant = live_livekit.participant_grant(str(session_id), user_id, role,
                                           publish_revoked=bool(me.get("media_publish_revoked")),
                                           recording_consent=bool(me.get("recording_consent")))
    profile = (await _profiles([user_id])).get(user_id) or {}
    room = LiveMediaRoom(provider_key=live_livekit.PROVIDER_KEY, provider_session_ref=str(session["provider_session_ref"]), state="active")
    token = live_livekit.issue_participant_token(config, room, grant,
                                                 display_name=str(profile.get("display_name") or profile.get("username") or ""))
    return {"provider": token.provider_key, "server_url": config.ws_url, "token": token.opaque_token,
            "expires_at": token.expires_at.isoformat(), "can_publish": token.can_publish,
            "can_subscribe": token.can_subscribe, "role": role}


@router.post("/sessions/{session_id}/recording-consent")
async def set_live_recording_consent(session_id: uuid.UUID, payload: LiveRecordingConsent,
                                     user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _session_access(session_id, str(user["id"]))
    result = await _rpc("set_live_recording_consent", {
        "p_session_id": str(session_id), "p_user_id": str(user["id"]),
        "p_consent": payload.consent, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "participant": result.get("participant"), "recording_provider_enabled": False}


# ------------------------------------------------------ stage events & sync
@router.post("/sessions/{session_id}/stage-events", status_code=201)
async def append_live_stage_event(session_id: uuid.UUID, payload: LiveStageEventCreate,
                                  user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("append_live_stage_event", {
        "p_session_id": str(session_id), "p_actor_user_id": str(user["id"]),
        "p_event_type": payload.event_type, "p_payload": payload.payload, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "event": result.get("event")}


@router.get("/sessions/{session_id}/stage-events")
async def list_live_stage_events(session_id: uuid.UUID, after_seq: int = Query(default=0, ge=0),
                                 limit: int = Query(default=100, ge=1, le=500),
                                 user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _session_access(session_id, str(user["id"]))
    rows = await _stage_events(session_id, after_seq, limit)
    return {"items": rows, "next_after_seq": max((int(row.get("event_seq") or 0) for row in rows), default=after_seq)}


async def _stage_events(session_id: uuid.UUID, after_seq: int, limit: int) -> list[dict[str, Any]]:
    params = {"select": "id,event_seq,actor_user_id,event_type,payload,created_at",
              "session_id": f"eq.{session_id}", "event_seq": f"gt.{after_seq}", "order": "event_seq.asc", "limit": str(limit)}
    if after_seq == 0:
        # First sync after (re)connect: newest window only, returned in ascending order.
        params["order"] = "event_seq.desc"
        rows = await _db("GET", "live_stage_events", params=params) or []
        return list(reversed(rows))
    return await _db("GET", "live_stage_events", params=params) or []


async def _chat_messages(session_id: uuid.UUID, after_seq: int, limit: int) -> list[dict[str, Any]]:
    params = {"select": "id,message_seq,author_user_id,body,created_at", "session_id": f"eq.{session_id}",
              "hidden_at": "is.null", "message_seq": f"gt.{after_seq}", "order": "message_seq.asc", "limit": str(limit)}
    if after_seq == 0:
        params["order"] = "message_seq.desc"
        rows = list(reversed(await _db("GET", "live_chat_messages", params=params) or []))
    else:
        rows = await _db("GET", "live_chat_messages", params=params) or []
    profiles = await _profiles([str(row.get("author_user_id")) for row in rows])
    return [{**row, "author": profiles.get(str(row.get("author_user_id")))} for row in rows]


async def _reaction_counts(session_id: uuid.UUID) -> dict[str, int]:
    rows = await _db("GET", "live_stage_events", params={
        "select": "payload", "session_id": f"eq.{session_id}", "event_type": "eq.stage_reaction_added", "limit": "10000",
    }) or []
    counts: dict[str, int] = {}
    for row in rows:
        reaction = str((row.get("payload") or {}).get("reaction") or "")
        if reaction:
            counts[reaction] = counts.get(reaction, 0) + 1
    return counts


@router.post("/sessions/{session_id}/sync")
async def sync_live_session(session_id: uuid.UUID, payload: LiveSync,
                            user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """Presence heartbeat plus incremental state delta; also the reconnect/recovery entry point."""
    user_id = str(user["id"])
    session, me, role = await _session_with_role(session_id, user_id)
    if role is None:
        if me and me.get("status") == "removed":
            raise HTTPException(403, detail={"code": "LIVE_PARTICIPANT_REMOVED", "message": "Akses ke sesi telah dicabut host."})
        raise HTTPException(403, detail={"code": "LIVE_STAGE_PARTICIPANT_REQUIRED", "message": "Bergabunglah ke sesi terlebih dahulu."})
    if session.get("status") not in TERMINAL_STATUSES:
        beat = await _rpc("heartbeat_live_presence", {"p_session_id": str(session_id), "p_user_id": user_id})
        session = {**session, **(beat.get("session") or {})}
    events = await _stage_events(session_id, payload.after_event_seq, 200)
    chat = await _chat_messages(session_id, payload.after_chat_seq, 200)
    participants = await _participants_view(session_id)
    me = next((p for p in participants if str(p.get("user_id")) == user_id), me)
    hidden = [str((e.get("payload") or {}).get("message_id")) for e in events if e.get("event_type") == "chat_message_hidden"]
    return {
        "session": _public_session(session),
        "my_role": role,
        "my_participant": me,
        "participants": participants,
        "online_count": sum(1 for p in participants if p.get("online")),
        "events": events,
        "chat": chat,
        "hidden_chat_message_ids": hidden,
        "reactions": await _reaction_counts(session_id),
        "next_event_seq": max((int(e.get("event_seq") or 0) for e in events), default=payload.after_event_seq),
        "next_chat_seq": max((int(m.get("message_seq") or 0) for m in chat), default=payload.after_chat_seq),
        "media_plane": _media_plane(session),
        "server_time": datetime.now(timezone.utc).isoformat(),
    }


# -------------------------------------------------------------------- chat
@router.get("/sessions/{session_id}/chat")
async def list_live_chat(session_id: uuid.UUID, after_seq: int = Query(default=0, ge=0),
                         limit: int = Query(default=100, ge=1, le=200),
                         user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await _session_access(session_id, str(user["id"]))
    rows = await _chat_messages(session_id, after_seq, limit)
    return {"items": rows, "next_after_seq": max((int(r.get("message_seq") or 0) for r in rows), default=after_seq)}


@router.post("/sessions/{session_id}/chat", status_code=201)
async def post_live_chat(session_id: uuid.UUID, payload: LiveChatCreate,
                         user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("post_live_chat_message", {
        "p_session_id": str(session_id), "p_user_id": str(user["id"]),
        "p_body": payload.body.strip(), "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "message": result.get("message")}


@router.post("/sessions/{session_id}/chat/{message_id}/hide")
async def hide_live_chat(session_id: uuid.UUID, message_id: uuid.UUID, payload: LiveChatHide,
                         user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await _rpc("hide_live_chat_message", {
        "p_session_id": str(session_id), "p_actor_user_id": str(user["id"]), "p_message_id": str(message_id),
        "p_reason": payload.reason, "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "message_id": str(message_id)}


@router.post("/sessions/{session_id}/reports", status_code=201)
async def report_live_session(session_id: uuid.UUID, payload: LiveReportCreate,
                              user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    session = await _load_session(session_id)
    if session.get("visibility") != "public":
        await _session_access(session_id, str(user["id"]))
    result = await _rpc("report_live_session", {
        "p_session_id": str(session_id), "p_reporter_user_id": str(user["id"]), "p_category": payload.category,
        "p_details": payload.details, "p_target_user_id": str(payload.target_user_id) if payload.target_user_id else None,
        "p_chat_message_id": str(payload.chat_message_id) if payload.chat_message_id else None,
        "p_idempotency_key": payload.idempotency_key,
    })
    return {"outcome": result.get("outcome"), "report_id": (result.get("report") or {}).get("id")}


# ------------------------------------------------------------- webhooks
@router.post("/webhooks/livekit")
async def livekit_webhook(request: Request, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    config = live_livekit.load_config()
    if config is None:
        raise HTTPException(503, detail={"code": "LIVE_MEDIA_PROVIDER_NOT_CONFIGURED", "message": "LiveKit belum dikonfigurasi."})
    raw = await request.body()
    if len(raw) > 256 * 1024:
        raise HTTPException(413, detail={"code": "LIVEKIT_WEBHOOK_TOO_LARGE", "message": "Payload terlalu besar."})
    try:
        webhook, body = live_livekit.verify_webhook(config, raw, authorization)
    except live_livekit.LiveKitWebhookRejected as exc:
        raise HTTPException(401, detail={"code": str(exc), "message": "Webhook LiveKit ditolak."}) from exc
    participant = body.get("participant") or {}
    if not webhook.provider_session_ref.startswith("allpha-live-"):
        return {"outcome": "ignored"}
    result = await _rpc("record_live_media_webhook", {
        "p_provider_key": webhook.provider_key, "p_provider_event_id": webhook.event_id,
        "p_event_type": webhook.event_type, "p_provider_session_ref": webhook.provider_session_ref,
        "p_participant_identity": str(participant.get("identity") or "") or None,
        "p_participant_sid": str(participant.get("sid") or "") or None,
        "p_occurred_at": webhook.occurred_at.isoformat(), "p_payload_digest": webhook.payload_digest,
    })
    return {"outcome": result.get("outcome")}


# -------------------------------------------------------------- operator
@operator_router.get("/sessions")
async def operator_list_live_sessions(status: str = Query(default="active", pattern="^(active|all)$"),
                                      limit: int = Query(default=50, ge=1, le=200),
                                      operator: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    params = {"select": SESSION_FIELDS, "order": "updated_at.desc", "limit": str(limit)}
    if status == "active":
        params["status"] = "in.(planned,preparing,live,paused,reconnecting)"
    rows = await _db("GET", "live_sessions", params=params) or []
    hosts = await _profiles([str(r.get("host_user_id")) for r in rows])
    open_reports: dict[str, int] = {}
    if rows:
        reports = await _db("GET", "live_session_reports", params={
            "select": "session_id", "status": "eq.open", "session_id": "in.(" + ",".join(str(r["id"]) for r in rows) + ")",
            "limit": "5000"}) or []
        for row in reports:
            open_reports[str(row["session_id"])] = open_reports.get(str(row["session_id"]), 0) + 1
    return {"items": [{**r, "host": hosts.get(str(r.get("host_user_id"))), "open_reports": open_reports.get(str(r["id"]), 0)} for r in rows]}


@operator_router.post("/sessions/{session_id}/stop")
async def operator_stop_live_session(session_id: uuid.UUID, payload: OperatorStop, request: Request,
                                     operator: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    result = await _rpc("operator_stop_live_session", {
        "p_session_id": str(session_id), "p_operator_user_id": str(operator["id"]), "p_reason": payload.reason,
    })
    session = result.get("session") or {}
    await _end_media_room(session)
    await write_operator_audit(request, actor_user_id=str(operator["id"]), action="live.session.moderation_stop",
                               outcome="allowed", resource_type="live_session", resource_id=str(session_id),
                               metadata={"outcome": result.get("outcome")})
    return {"outcome": result.get("outcome"), "session": _public_session(session)}


@operator_router.get("/reports")
async def operator_list_live_reports(status: str = Query(default="open", pattern="^(open|dismissed|actioned)$"),
                                     operator: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    rows = await _db("GET", "live_session_reports", params={
        "select": "id,session_id,reporter_user_id,target_user_id,chat_message_id,category,details,status,created_at,reviewed_at",
        "status": f"eq.{status}", "order": "created_at.desc", "limit": "200"}) or []
    return {"items": rows}


@operator_router.post("/reports/{report_id}/review")
async def operator_review_live_report(report_id: uuid.UUID, payload: OperatorReportReview, request: Request,
                                      operator: dict[str, Any] = Depends(require_operator_scope("platform:content.moderate"))) -> dict[str, Any]:
    result = await _rpc("review_live_session_report", {
        "p_report_id": str(report_id), "p_operator_user_id": str(operator["id"]), "p_status": payload.status,
    })
    await write_operator_audit(request, actor_user_id=str(operator["id"]), action="live.report.review",
                               outcome="allowed", resource_type="live_session_report", resource_id=str(report_id),
                               metadata={"status": payload.status})
    return {"outcome": result.get("outcome"), "report": result.get("report")}
