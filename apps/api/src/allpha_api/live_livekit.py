"""LiveKit Cloud adapter for the Live media plane (ADR-WP10-001, approved 2026-12-10).

The adapter only transports media: Allpha's FastAPI control plane stays authoritative for
session state, roles, moderation, consent and audit. Credentials stay server-side; clients
receive short-lived, room- and role-scoped access tokens only.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import jwt

from allpha_api.live_media_contract import (
    LiveMediaParticipantGrant,
    LiveMediaRoom,
    LiveMediaRoomRequest,
    LiveMediaToken,
    LiveMediaWebhook,
    MAX_TOKEN_TTL_SECONDS,
)

PROVIDER_KEY = "livekit"
_TIMEOUT = httpx.Timeout(10.0, connect=3.0)
PUBLISH_ROLES = frozenset({"host", "cohost", "speaker", "guest"})


class LiveKitUnavailable(RuntimeError):
    """LiveKit is not configured or did not confirm the operation."""


class LiveKitWebhookRejected(ValueError):
    """Webhook signature, digest or payload is invalid."""


@dataclass(frozen=True)
class LiveKitConfig:
    url: str
    api_key: str
    api_secret: str

    @property
    def http_url(self) -> str:
        if self.url.startswith("wss://"):
            return "https://" + self.url[len("wss://"):]
        if self.url.startswith("ws://"):
            return "http://" + self.url[len("ws://"):]
        return self.url

    @property
    def ws_url(self) -> str:
        if self.url.startswith("https://"):
            return "wss://" + self.url[len("https://"):]
        if self.url.startswith("http://"):
            return "ws://" + self.url[len("http://"):]
        return self.url


def load_config() -> LiveKitConfig | None:
    url = os.getenv("LIVEKIT_URL", "").strip().rstrip("/")
    key = os.getenv("LIVEKIT_API_KEY", "").strip()
    secret = os.getenv("LIVEKIT_API_SECRET", "").strip()
    if not url or not key or not secret:
        return None
    if not url.startswith(("wss://", "https://", "ws://", "http://")):
        return None
    return LiveKitConfig(url=url, api_key=key, api_secret=secret)


def room_name(session_id: str) -> str:
    return f"allpha-live-{session_id}"


def _jwt(config: LiveKitConfig, claims: dict[str, Any], ttl_seconds: int) -> tuple[str, datetime]:
    now = int(time.time())
    expires = now + ttl_seconds
    payload = {"iss": config.api_key, "nbf": now - 5, "exp": expires, **claims}
    token = jwt.encode(payload, config.api_secret, algorithm="HS256")
    return token, datetime.fromtimestamp(expires, tz=timezone.utc)


def participant_grant(session_id: str, user_id: str, role: str, *, publish_revoked: bool,
                      recording_consent: bool, ttl_seconds: int = MAX_TOKEN_TTL_SECONDS) -> LiveMediaParticipantGrant:
    can_publish = role in PUBLISH_ROLES and not publish_revoked
    return LiveMediaParticipantGrant(
        session_id=session_id, user_id=user_id, role=role,  # type: ignore[arg-type]
        can_publish=can_publish, can_subscribe=True,
        recording_consent=recording_consent, ttl_seconds=min(ttl_seconds, MAX_TOKEN_TTL_SECONDS),
    )


def issue_participant_token(config: LiveKitConfig, room: LiveMediaRoom, grant: LiveMediaParticipantGrant,
                            *, display_name: str = "") -> LiveMediaToken:
    video: dict[str, Any] = {
        "room": room.provider_session_ref,
        "roomJoin": True,
        "canSubscribe": grant.can_subscribe,
        "canPublish": grant.can_publish,
        # Chat/reactions travel through FastAPI (moderated, persisted); data channels stay closed.
        "canPublishData": False,
        "canUpdateOwnMetadata": False,
    }
    if grant.can_publish:
        video["canPublishSources"] = ["camera", "microphone", "screen_share", "screen_share_audio"]
    claims = {
        "sub": grant.user_id,
        "name": display_name[:120],
        "metadata": json.dumps({"role": grant.role, "session_id": grant.session_id}),
        "video": video,
    }
    token, expires = _jwt(config, claims, grant.ttl_seconds)
    return LiveMediaToken(provider_key=PROVIDER_KEY, opaque_token=token, expires_at=expires,
                          can_publish=grant.can_publish, can_subscribe=grant.can_subscribe)


async def _room_service(config: LiveKitConfig, method: str, body: dict[str, Any], room: str) -> dict[str, Any]:
    token, _ = _jwt(config, {"video": {"roomCreate": True, "roomAdmin": True, "roomList": True, "room": room}}, 60)
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            response = await client.post(
                f"{config.http_url}/twirp/livekit.RoomService/{method}", json=body,
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise LiveKitUnavailable(f"LIVEKIT_{method.upper()}_UNREACHABLE") from exc
    if response.status_code == 404 and method in {"RemoveParticipant", "UpdateParticipant", "DeleteRoom"}:
        return {}
    if response.status_code >= 400:
        raise LiveKitUnavailable(f"LIVEKIT_{method.upper()}_FAILED_{response.status_code}")
    try:
        return response.json() if response.content else {}
    except ValueError as exc:
        raise LiveKitUnavailable(f"LIVEKIT_{method.upper()}_RESPONSE_INVALID") from exc


async def create_room(config: LiveKitConfig, request: LiveMediaRoomRequest) -> LiveMediaRoom:
    name = room_name(request.session_id)
    await _room_service(config, "CreateRoom", {
        "name": name, "empty_timeout": 600, "departure_timeout": 120,
        "max_participants": request.max_participants,
        "metadata": json.dumps({"session_id": request.session_id, "session_version": request.session_version}),
    }, name)
    return LiveMediaRoom(provider_key=PROVIDER_KEY, provider_session_ref=name, state="created")


async def end_room(config: LiveKitConfig, room_ref: str) -> None:
    await _room_service(config, "DeleteRoom", {"room": room_ref}, room_ref)


async def remove_participant(config: LiveKitConfig, room_ref: str, identity: str) -> None:
    await _room_service(config, "RemoveParticipant", {"room": room_ref, "identity": identity}, room_ref)


async def update_participant_permission(config: LiveKitConfig, room_ref: str, identity: str, *,
                                        can_publish: bool, role: str) -> None:
    permission: dict[str, Any] = {"can_subscribe": True, "can_publish": can_publish, "can_publish_data": False}
    if can_publish:
        permission["can_publish_sources"] = ["CAMERA", "MICROPHONE", "SCREEN_SHARE", "SCREEN_SHARE_AUDIO"]
    await _room_service(config, "UpdateParticipant", {
        "room": room_ref, "identity": identity, "permission": permission,
        "metadata": json.dumps({"role": role}),
    }, room_ref)


def verify_webhook(config: LiveKitConfig, raw_body: bytes, authorization: str | None) -> tuple[LiveMediaWebhook, dict[str, Any]]:
    if not authorization:
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_AUTH_MISSING")
    token = authorization.removeprefix("Bearer ").strip()
    try:
        claims = jwt.decode(token, config.api_secret, algorithms=["HS256"], options={"require": ["exp", "iss"]},
                            leeway=timedelta(seconds=30))
    except jwt.PyJWTError as exc:
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_SIGNATURE_INVALID") from exc
    if claims.get("iss") != config.api_key:
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_ISSUER_INVALID")
    expected = claims.get("sha256")
    digest = hashlib.sha256(raw_body).digest()
    if not isinstance(expected, str):
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_DIGEST_MISSING")
    try:
        if base64.b64decode(expected) != digest:
            raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_DIGEST_MISMATCH")
    except (ValueError, TypeError) as exc:
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_DIGEST_INVALID") from exc
    try:
        body = json.loads(raw_body)
    except ValueError as exc:
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_BODY_INVALID") from exc
    event_id = str(body.get("id") or "")
    event_type = str(body.get("event") or "")
    room = body.get("room") or {}
    if not event_id or not event_type or not isinstance(room, dict):
        raise LiveKitWebhookRejected("LIVEKIT_WEBHOOK_BODY_INVALID")
    created = body.get("createdAt") or body.get("created_at")
    try:
        occurred = datetime.fromtimestamp(int(created), tz=timezone.utc) if created else datetime.now(timezone.utc)
    except (TypeError, ValueError):
        occurred = datetime.now(timezone.utc)
    webhook = LiveMediaWebhook(provider_key=PROVIDER_KEY, event_id=event_id, provider_session_ref=str(room.get("name") or ""),
                               event_type=event_type, occurred_at=occurred, payload_digest=hashlib.sha256(raw_body).hexdigest())
    return webhook, body
