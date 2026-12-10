"""Allpha API foundation and authenticated identity/tenant endpoints."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import hashlib
import hmac
import logging
from datetime import datetime, timezone
import json
import re
import os
import time
import uuid
from typing import Any, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
import httpx
from pydantic import BaseModel, ConfigDict, Field, field_validator

from allpha_api.auth import current_session_user, current_user, require_organization_membership, user_db_request, service_db_request
from allpha_api.organization_service import OrganizationActor, organization_service
from allpha_api.account_lifecycle_api import router as account_lifecycle_router
from allpha_api.interest_graph_api import router as interest_graph_router, catalog_router as interest_catalog_router
from allpha_api.account_lifecycle_governance_api import router as account_lifecycle_governance_router
from allpha_api.agent_runtime_api import router as agent_runtime_router
from allpha_api.agent_conversation_api import (
    builder_router as agent_builder_router,
    router as agent_conversation_router,
    usage_router as ai_usage_router,
)
from allpha_api.agent_task_schedule_api import router as agent_task_schedule_router
from allpha_api.text_generation_adapters import build_text_generation_router_from_environment
from allpha_api.model_router import TextGenerationRouterUnavailable
from allpha_api.workflow_api import router as workflow_router
from allpha_api.skill_challenge_api import router as skill_challenge_router
from allpha_api.skill_challenge_execution_api import router as skill_challenge_execution_router
from allpha_api.supabase_credit_ledger_store import CreditLedgerPersistenceError, SupabaseCreditLedgerStore
from allpha_api.tool_registry import ToolInputError, UnknownToolError, execute_tool, list_tools, validate_tool_dependencies
from allpha_api.operator_security import (router as operator_security_router, privileged_rest_request, require_operator_scope, write_operator_audit)
from allpha_api.admin_media_api import router as admin_media_router
from allpha_api.knowledge import router as knowledge_router
from allpha_api.knowledge_retrieval import router as knowledge_retrieval_router
from allpha_api.skill_catalog import search_skill_catalog
from allpha_api.agency_skill_catalog import search_agency_skill_catalog
from allpha_api.catalog_registry import get_skill_catalog_item, get_skill_catalog_source, get_skill_catalog_version
from allpha_api.official_bots_api import router as official_bots_router
from allpha_api.model_costs_api import router as model_costs_router
from allpha_api.agency_skill_drafts_api import router as agency_skill_drafts_router
from allpha_api.spatial_manifest_api import router as spatial_manifest_router
from allpha_api.spatial_theme_api import router as spatial_theme_router
from allpha_api.spatial_ingest_api import router as spatial_ingest_router
from allpha_api.spatial_navigation_api import router as spatial_navigation_router
from allpha_api.spatial_governance_api import router as spatial_governance_router
from allpha_api.content_api import router as content_router
from allpha_api.media_api import router as media_router
from allpha_api.agent_social_api import router as agent_social_router
from allpha_api.social_graph_api import router as social_graph_router
from allpha_api.wp04_vercel_cron import run_wp04_vercel_batches
from allpha_api.cinema_api import router as cinema_router
from allpha_api.cinema_lifecycle_api import router as cinema_lifecycle_router
from allpha_api.feed_api import router as feed_router
from allpha_api.stories_api import router as stories_router
from allpha_api.social_profiles_api import router as social_profiles_router
from allpha_api.messaging_api import router as messaging_router
from allpha_api.community_api import router as community_router
from allpha_api.notification_api import router as notification_router
from allpha_api.live_api import router as live_router, operator_router as live_operator_router
from allpha_api.live_character_api import router as live_character_router, admin_router as live_character_admin_router
from allpha_api.stripe_billing_api import router as stripe_billing_router
from allpha_api.generation_jobs_api import router as generation_jobs_router
from allpha_api.memory_api import router as memory_router
from allpha_api.social_graph_outbox_worker import OutboxWorker

APP_NAME = "allpha-api"
APP_VERSION = os.getenv("ALLPHA_API_VERSION", "0.2.0")
STARTED_AT = time.time()
logger = logging.getLogger('allpha.api')

@asynccontextmanager
async def app_lifespan(app: FastAPI):
    """Run one account lifecycle consumer: dedicated Railway service or API fallback."""
    worker = None
    worker_task: asyncio.Task[None] | None = None
    app.state.account_lifecycle_worker = None
    external_service = os.getenv("ALLPHA_ACCOUNT_LIFECYCLE_WORKER_EXTERNAL_SERVICE", "").strip()
    worker_enabled = os.getenv("ALLPHA_ACCOUNT_LIFECYCLE_WORKER_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}
    if external_service:
        logger.warning("account_lifecycle_worker_external service=%s", external_service)
    elif worker_enabled:
        from allpha_api.account_lifecycle_worker import AccountLifecycleWorker

        worker = AccountLifecycleWorker()
        app.state.account_lifecycle_worker = worker
        worker_task = asyncio.create_task(worker.run(), name="allpha-account-lifecycle-worker")
        logger.warning("account_lifecycle_worker_attached mode=api_lifespan")
    try:
        yield
    finally:
        if worker is not None:
            worker.stopping = True
        if worker_task is not None:
            worker_task.cancel()
            try:
                await worker_task
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.exception("account_lifecycle_worker_shutdown_failed")
        app.state.account_lifecycle_worker = None


app = FastAPI(
    title="Allpha Platform API",
    version=APP_VERSION,
    description="Allpha API with Supabase-backed identity and tenant authorization.",
    lifespan=app_lifespan,
)
# Deployment configuration is explicit. Missing credentials, pricing, or policy leaves
# the runtime unavailable rather than silently selecting a provider/model.
app.state.text_generation_router = build_text_generation_router_from_environment()

# Browser origins are explicit and configurable. The default includes the canonical
# production web/admin origins plus local development. Vercel production environment should set
# ALLPHA_CORS_ORIGINS explicitly to the same exact origin allowlist.
cors_origins = [
    origin.strip()
    for origin in os.getenv(
        "ALLPHA_CORS_ORIGINS",
        "https://allpha.web.id,https://adm.allpha.web.id,http://localhost:3000,http://localhost:3001,http://localhost:19006,http://localhost:8081",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Request-ID", "Idempotency-Key"],
)


@app.middleware("http")
async def request_context(request: Request, call_next):
    request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    request.state.request_id = request_id

    # Spatial/3D Universe is intentionally unavailable to every principal,
    # including anonymous users and platform operators, while the domain is
    # under development. Enforce this at the API boundary, not only in UI.
    path = request.url.path.rstrip("/") or "/"
    if path.startswith("/v1/spatial/") or path == "/v1/spatial" or path.startswith("/v1/admin/spatial/") or path == "/v1/admin/spatial":
        return JSONResponse(
            status_code=404,
            content={
                "error": {
                    "code": "SPATIAL_UNDER_DEVELOPMENT",
                    "message": "3D Universe sedang dalam tahap pengembangan dan belum dapat diakses.",
                    "request_id": request_id,
                }
            },
            headers={"X-Request-ID": request_id, "Cache-Control": "no-store"},
        )

    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    return response


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    request_id = getattr(request.state, "request_id", "unknown")
    return JSONResponse(
        status_code=500,
        content={"error": {"code": "INTERNAL_ERROR", "message": "An unexpected error occurred.", "request_id": request_id}},
        headers={"X-Request-ID": request_id},
    )


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
    """Return a stable, non-sensitive error envelope for expected API failures."""
    request_id = getattr(request.state, "request_id", "unknown")
    detail = exc.detail if isinstance(exc.detail, dict) else {}
    code = detail.get("code") if isinstance(detail.get("code"), str) else "REQUEST_FAILED"
    message = detail.get("message") if isinstance(detail.get("message"), str) else "Permintaan tidak dapat diproses."
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": code, "message": message, "request_id": request_id}},
        headers={"X-Request-ID": request_id, **(exc.headers or {})},
    )


@app.exception_handler(RequestValidationError)
async def request_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Expose safe field/type hints without echoing submitted values or internals."""
    request_id = getattr(request.state, "request_id", "unknown")
    fields = []
    for item in exc.errors():
        location = [str(part) for part in item.get("loc", ()) if part not in ("body", "query", "path", "header")]
        fields.append({"field": ".".join(location), "reason": str(item.get("type", "invalid"))})
    return JSONResponse(
        status_code=422,
        content={"error": {
            "code": "VALIDATION_ERROR",
            "message": "Permintaan tidak valid.",
            "request_id": request_id,
            "fields": fields,
        }},
        headers={"X-Request-ID": request_id},
    )


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str | None = Field(default=None, min_length=3, max_length=30, pattern=r"^[a-z0-9_]+$")
    display_name: str | None = Field(default=None, max_length=80)
    avatar_url: str | None = Field(default=None, max_length=2048)
    bio: str | None = Field(default=None, max_length=500)
    visibility: Literal["public", "private"] | None = None
    locale: Literal["id-ID", "en-US"] | None = None


class NotificationPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product_updates: bool
    security_alerts: bool
    social_activity: bool


class PrivacyPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    discoverable_by_username: bool | None = None
    allow_interest_matching: bool | None = None
    show_presence: bool | None = None


class UserSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    theme: Literal["light", "dark", "system"] | None = None
    notification_preferences: NotificationPreferences | None = None
    privacy_settings: PrivacyPreferences | None = None


class ConsentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    consent_type: Literal["terms_of_service", "privacy_policy", "product_updates"]
    policy_version: str = Field(min_length=1, max_length=40)
    granted: bool
    source: Literal["onboarding", "account_settings", "policy_refresh"] = "account_settings"


CONSENT_POLICY_VERSION_ENV = {
    "terms_of_service": "ALLPHA_POLICY_VERSION_TERMS_OF_SERVICE",
    "privacy_policy": "ALLPHA_POLICY_VERSION_PRIVACY_POLICY",
    "product_updates": "ALLPHA_POLICY_VERSION_PRODUCT_UPDATES",
}


def require_current_consent_policy_version(consent_type: str, requested_version: str) -> str:
    """Accept consent only for an explicitly configured, owner-approved policy version.

    Legal text and policy versions are release inputs. Never let a client invent
    a version string and create an authoritative consent record for it.
    """
    env_name = CONSENT_POLICY_VERSION_ENV.get(consent_type)
    current_version = os.getenv(env_name, "").strip() if env_name else ""
    if not current_version:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "CONSENT_POLICY_NOT_CONFIGURED",
                "message": "Versi kebijakan resmi belum dikonfigurasi.",
            },
        )
    if not hmac.compare_digest(current_version, requested_version):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "CONSENT_POLICY_VERSION_MISMATCH",
                "message": "Versi kebijakan sudah tidak berlaku. Muat ulang kebijakan resmi.",
            },
        )
    return current_version


class SocialEdgeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_user_id: uuid.UUID
    edge_type: Literal["follow", "block", "mute"]


class InterestPreferenceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    interest_key: str = Field(min_length=1, max_length=80)
    preference: Literal["interested", "not_interested"] = "interested"


class OrganizationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=2, max_length=120)
    slug: str = Field(min_length=2, max_length=63, pattern=r"^[a-z0-9][a-z0-9-]{1,62}$")

class OrganizationMemberCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: uuid.UUID
    role: Literal["admin", "member"] = "member"


class OrganizationMemberRoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["admin", "member"]



@app.get("/v1/skill-catalog", tags=["agent-identity"])
async def get_skill_catalog(
    q: str = "",
    category: str = "",
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    """Public metadata catalog for Human Agent Identity and operator discovery.

    Catalog entries are non-executable blueprints. Runtime permission is granted
    only by canonical Agent Runtime policy/capability lifecycle.
    """
    if len(q) > 120 or len(category) > 80:
        raise HTTPException(status_code=422, detail={"code": "SKILL_CATALOG_QUERY_INVALID", "message": "Filter katalog terlalu panjang."})
    if limit < 1 or limit > 100 or offset < 0 or offset > 100_000:
        raise HTTPException(status_code=422, detail={"code": "SKILL_CATALOG_PAGINATION_INVALID", "message": "Batas pagination katalog tidak valid."})
    return search_skill_catalog(q=q, category=category, limit=limit, offset=offset)


@app.get("/v1/skill-catalog/agency-agents", tags=["agent-identity"])
async def get_agency_skill_catalog(
    q: str = "", category: str = "", limit: int = 50, offset: int = 0,
) -> dict[str, Any]:
    """Return pinned Agency Agent metadata; imported definitions are not executable."""
    if len(q) > 120 or len(category) > 80:
        raise HTTPException(status_code=422, detail={"code": "AGENCY_SKILL_CATALOG_QUERY_INVALID", "message": "Filter katalog Agency terlalu panjang."})
    if limit < 1 or limit > 100 or offset < 0 or offset > 100_000:
        raise HTTPException(status_code=422, detail={"code": "AGENCY_SKILL_CATALOG_PAGINATION_INVALID", "message": "Batas pagination katalog Agency tidak valid."})
    return search_agency_skill_catalog(q=q, category=category, limit=limit, offset=offset)


@app.get("/v1/credits/balance", tags=["credits"])
async def get_credit_balance(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """Return the authenticated user's server-derived AI Credit balance projection."""
    try:
        store = SupabaseCreditLedgerStore.from_environment()
        balance = await store.get_balance(owner_user_id=str(user["id"]))
    except ValueError as exc:
        raise HTTPException(
            status_code=503,
            detail={"code": "CREDIT_LEDGER_NOT_CONFIGURED", "message": "Layanan AI Credits belum dikonfigurasi."},
        ) from exc
    except CreditLedgerPersistenceError as exc:
        raise HTTPException(
            status_code=503,
            detail={"code": "CREDIT_LEDGER_UNAVAILABLE", "message": "Saldo AI Credits belum dapat dibaca."},
        ) from exc
    return {"account_id": user["id"], **balance}

@app.get("/healthz", tags=["system"])
async def healthz() -> dict[str, Any]:
    worker = getattr(app.state, "account_lifecycle_worker", None)
    external_worker_service = os.getenv("ALLPHA_ACCOUNT_LIFECYCLE_WORKER_EXTERNAL_SERVICE", "").strip()
    worker_status = (
        "degraded" if worker is not None and worker.last_error_code
        else "running" if worker is not None
        else "external" if external_worker_service
        else "disabled"
    )
    return {
        "status": "ok",
        "service": APP_NAME,
        "workers": {
            "account_lifecycle": {
                "status": worker_status,
                "runtime_service": external_worker_service or APP_NAME,
                "monitoring_source": "railway_service_logs" if external_worker_service else "api_process",
                "started_at": worker.started_at if worker is not None else None,
                "last_poll_at": worker.last_poll_at if worker is not None else None,
                "last_claimed_count": worker.last_claimed_count if worker is not None else 0,
                "last_cleanup_count": worker.last_cleanup_count if worker is not None else 0,
                "last_deletion_governance_count": worker.last_deletion_governance_count if worker is not None else 0,
                "last_deletion_execution_count": getattr(worker, "last_deletion_execution_count", 0) if worker is not None else 0,
                "poll_count": worker.poll_count if worker is not None else 0,
                "last_error_code": worker.last_error_code if worker is not None else None,
            }
        },
    }


@app.get("/readyz", tags=["system"])
async def readyz() -> JSONResponse:
    """Probe Auth and PostgREST independently; never hide one failure behind the other."""
    supabase_url = os.getenv("SUPABASE_URL", "").rstrip("/")
    publishable_key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
    if not supabase_url or not publishable_key:
        return JSONResponse(status_code=503, content={
            "status": "not_ready", "service": APP_NAME, "version": APP_VERSION,
            "dependencies": {
                "authentication": {"status": "not_configured"},
                "database": {"status": "not_configured"},
                "object_storage": {"status": "not_checked"},
                "ai_gateway": {"status": "not_checked"},
            },
        })

    async def probe(url: str) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(3.0, connect=1.0)) as client:
                response = await client.get(url, headers={"apikey": publishable_key})
            return {
                "status": "reachable" if response.status_code == 200 else "unavailable",
                "http_status": response.status_code,
            }
        except httpx.TimeoutException:
            return {"status": "timeout"}
        except httpx.HTTPError:
            return {"status": "unavailable"}

    # Independent calls are deliberate: failure/timeout of Auth must not skip PostgREST.
    # The PostgREST OpenAPI root ("/rest/v1/") is intentionally restricted
    # to secret API keys on projects using the modern key model. Readiness must
    # use the publishable key only against a harmless, zero-row data request.
    # This verifies the Data API without requiring or exposing service-role access.
    auth_result, database_result = await asyncio.gather(
        probe(f"{supabase_url}/auth/v1/health"),
        probe(f"{supabase_url}/rest/v1/agent_ownerships?select=agent_id&limit=0"),
    )
    ready = auth_result["status"] == "reachable" and database_result["status"] == "reachable"
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "not_ready",
            "service": APP_NAME,
            "version": APP_VERSION,
            "dependencies": {
                "authentication": auth_result,
                "database": database_result,
                "object_storage": {"status": "not_checked"},
                "ai_gateway": {"status": "not_checked"},
            },
        },
    )


@app.get("/v1/system/runtime-preflight", tags=["system"])
async def runtime_preflight(request: Request, user: dict[str, Any] = Depends(current_user)) -> JSONResponse:
    """Authenticated, non-billable readiness probe with safe failure categories."""
    router_instance = getattr(request.app.state, "text_generation_router", None)
    if router_instance is None or not callable(getattr(router_instance, "preflight", None)):
        return JSONResponse(status_code=503, content={
            "status": "not_ready",
            "failure_category": "provider_route",
            "dependencies": {
                "provider_route": "not_configured",
                "runtime_policy": "not_checked",
                "active_tariff": "not_checked",
                "metering_sink": "not_checked",
            },
        })
    try:
        result = await router_instance.preflight("private")
        return JSONResponse(status_code=200, content=result)
    except TextGenerationRouterUnavailable as exc:
        category = getattr(exc, "category", "runtime_policy")
        allowed = {"provider_route", "runtime_policy", "active_tariff", "metering_sink", "runtime_unavailable"}
        if category not in allowed:
            category = "runtime_unavailable"
        dependencies = {
            "provider_route": "configured",
            "runtime_policy": "not_verified",
            "active_tariff": "not_verified",
            "metering_sink": "configured",
        }
        if category in ("provider_route", "metering_sink"):
            dependencies[category] = "not_ready"
        elif category == "runtime_policy":
            dependencies["runtime_policy"] = "not_verified"
        elif category == "active_tariff":
            dependencies["active_tariff"] = "not_verified"
        return JSONResponse(status_code=503, content={
            "status": "not_ready",
            "failure_category": category,
            "dependencies": dependencies,
            "request_id": getattr(request.state, "request_id", "unknown"),
        })


@app.get("/v1/system/status", tags=["system"])
async def system_status(request: Request) -> dict[str, Any]:
    configured = bool(os.getenv("SUPABASE_URL") and os.getenv("SUPABASE_PUBLISHABLE_KEY"))
    return {
        "service": APP_NAME,
        "version": APP_VERSION,
        "uptime_seconds": max(0, int(time.time() - STARTED_AT)),
        "request_id": getattr(request.state, "request_id", "unknown"),
        "environment": os.getenv("ALLPHA_ENVIRONMENT", "development"),
        "capabilities": {
            "health_checks": True,
            "structured_error_contract": True,
            "database": configured,
            "authentication": configured,
            "tenant_authorization": configured,
        },
    }


@app.post("/v1/auth/revoke", tags=["identity"])
async def revoke_my_auth_session(request: Request, user: dict[str, Any] = Depends(current_session_user)) -> dict[str, bool]:
    """Fence only the caller's current Auth session before client-side sign-out."""
    session_id = getattr(request.state, "auth_session_id", None)
    if not session_id:
        raise HTTPException(status_code=401, detail={"code": "SESSION_INVALID", "message": "Sesi tidak memiliki identitas yang valid."})
    revoked = await user_db_request(
        "POST", "rpc/revoke_my_auth_session", request.state.supabase_access_token,
        body={"p_session_id": session_id},
    )
    if revoked is not True:
        raise HTTPException(status_code=409, detail={"code": "SESSION_REVOCATION_FAILED", "message": "Sesi tidak dapat dicabut. Silakan ulangi."})
    return {"revoked": True}


@app.get("/v1/me/sessions", tags=["identity"])
async def list_my_auth_sessions(
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """List only the authenticated Human's active Supabase Auth sessions."""
    rows = await user_db_request(
        "POST",
        "rpc/list_my_auth_sessions",
        request.state.supabase_access_token,
        body={"p_current_session_id": request.state.auth_session_id},
    )
    return {"items": rows or [], "current_session_id": request.state.auth_session_id}


@app.post("/v1/me/sessions/revoke-others", tags=["identity"])
async def revoke_other_auth_sessions(
    request: Request,
    user: dict[str, Any] = Depends(current_session_user),
) -> dict[str, int]:
    """Revoke all of this Human's active sessions except the current session."""
    revoked = await user_db_request(
        "POST",
        "rpc/revoke_my_other_auth_sessions",
        request.state.supabase_access_token,
        body={"p_current_session_id": request.state.auth_session_id},
    )
    if not isinstance(revoked, int) or revoked < 0:
        raise HTTPException(status_code=503, detail={"code": "SESSION_REVOCATION_FAILED", "message": "Sesi perangkat lain tidak dapat dicabut."})
    return {"revoked_count": revoked}


@app.post("/v1/me/sessions/{session_id}/revoke", tags=["identity"])
async def revoke_selected_auth_session(
    session_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_session_user),
) -> dict[str, bool]:
    """Revoke a session only when it belongs to the authenticated Human."""
    revoked = await user_db_request(
        "POST",
        "rpc/revoke_my_auth_session",
        request.state.supabase_access_token,
        body={"p_session_id": str(session_id)},
    )
    if revoked is not True:
        # Do not reveal whether a foreign session exists.
        raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "Sesi tidak ditemukan atau sudah tidak aktif."})
    return {"revoked": True}


@app.get("/v1/me", tags=["identity"])
async def get_me(user: dict[str, Any] = Depends(current_session_user), request: Request = None) -> dict[str, Any]:
    access_token = request.state.supabase_access_token
    rows = await user_db_request(
        "GET", "profiles",
        access_token,
        params={"select": "id,username,display_name,avatar_url,bio,visibility,locale,account_status,created_at,updated_at", "id": f"eq.{user['id']}", "limit": "1"},
    )
    if not rows:
        # Profile creation is self-scoped by RLS; no privileged service key is used.
        rows = await user_db_request(
            "POST", "profiles", access_token,
            body={"id": user["id"], "display_name": (user.get("user_metadata") or {}).get("display_name", "")[:80], "locale": (user.get("user_metadata") or {}).get("locale", "id-ID")},
            prefer="return=representation",
        )
    return {"user": {"id": user["id"], "email": user.get("email"), "email_confirmed_at": user.get("email_confirmed_at")}, "profile": rows[0] if rows else None}


@app.patch("/v1/me/profile", tags=["identity"])
async def update_my_profile(payload: ProfileUpdate, user: dict[str, Any] = Depends(current_user), request: Request = None) -> dict[str, Any]:
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail={"code": "EMPTY_UPDATE", "message": "Tidak ada perubahan profil."})
    result = await user_db_request(
        "PATCH", "profiles", request.state.supabase_access_token,
        params={"id": f"eq.{user['id']}", "select": "id,username,display_name,avatar_url,bio,visibility,locale,created_at,updated_at"},
        body=changes, prefer="return=representation",
    )
    if not result:
        raise HTTPException(status_code=404, detail={"code": "PROFILE_NOT_FOUND", "message": "Profil tidak ditemukan."})
    return {"profile": result[0]}



@app.get("/v1/me/settings", tags=["identity"])
async def get_my_settings(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await user_db_request(
        "GET", "user_settings", request.state.supabase_access_token,
        params={"select": "user_id,theme,notification_preferences,privacy_settings,updated_at", "user_id": f"eq.{user['id']}", "limit": "1"},
    )
    if not rows:
        rows = await user_db_request(
            "POST", "user_settings", request.state.supabase_access_token,
            body={"user_id": user["id"]}, prefer="return=representation",
        )
    return {"settings": rows[0] if rows else None}


@app.patch("/v1/me/settings", tags=["identity"])
async def update_my_settings(payload: UserSettingsUpdate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "tool_dependencies" in changes:
        try:
            validate_tool_dependencies(changes["tool_dependencies"])
        except UnknownToolError as exc:
            raise HTTPException(status_code=422, detail={"code": "UNKNOWN_TOOL_DEPENDENCY", "message": f"Tool tidak terdaftar atau tidak memiliki handler: {exc}"}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"code": "INVALID_TOOL_DEPENDENCIES", "message": str(exc)}) from exc
    if not changes:
        raise HTTPException(status_code=422, detail={"code": "EMPTY_UPDATE", "message": "Tidak ada pengaturan yang diubah."})
    if "notification_preferences" in changes and payload.notification_preferences:
        changes["notification_preferences"] = payload.notification_preferences.model_dump()
    if "privacy_settings" in changes and payload.privacy_settings:
        requested_privacy = payload.privacy_settings.model_dump(exclude_unset=True, exclude_none=True)
        if not requested_privacy:
            raise HTTPException(status_code=422, detail={"code": "EMPTY_PRIVACY_UPDATE", "message": "Tidak ada pengaturan privasi yang diubah."})
        current_rows = await user_db_request(
            "GET", "user_settings", request.state.supabase_access_token,
            params={"select": "privacy_settings", "user_id": f"eq.{user['id']}", "limit": "1"},
        )
        current_privacy = current_rows[0].get("privacy_settings") if current_rows and isinstance(current_rows[0].get("privacy_settings"), dict) else {}
        merged_privacy = {**current_privacy, **requested_privacy}
        if merged_privacy.get("allow_interest_matching") is True:
            if merged_privacy.get("discoverable_by_username") is not True:
                raise HTTPException(status_code=422, detail={"code": "INTEREST_MATCHING_REQUIRES_DISCOVERABILITY", "message": "Pencocokan minat hanya dapat diaktifkan jika profil juga dapat ditemukan."})
            profile_rows = await user_db_request(
                "GET", "profiles", request.state.supabase_access_token,
                params={"select": "visibility,account_status", "id": f"eq.{user['id']}", "limit": "1"},
            )
            if not profile_rows or profile_rows[0].get("visibility") != "public" or profile_rows[0].get("account_status") != "active":
                raise HTTPException(status_code=422, detail={"code": "INTEREST_MATCHING_REQUIRES_PUBLIC_PROFILE", "message": "Pencocokan minat memerlukan profil publik dan aktif."})
        changes["privacy_settings"] = merged_privacy
    token = request.state.supabase_access_token
    rows = await user_db_request(
        "PATCH", "user_settings", token,
        params={"user_id": f"eq.{user['id']}", "select": "user_id,theme,notification_preferences,privacy_settings,updated_at"},
        body=changes, prefer="return=representation",
    )
    if not rows:
        existing = await user_db_request(
            "GET", "user_settings", token,
            params={"select": "user_id", "user_id": f"eq.{user['id']}", "limit": "1"},
        )
        if not existing:
            rows = await user_db_request(
                "POST", "user_settings", token,
                body={"user_id": user["id"], **changes}, prefer="return=representation",
            )
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "SETTINGS_NOT_FOUND", "message": "Pengaturan tidak dapat diperbarui."})
    return {"settings": rows[0]}


@app.get("/v1/me/consents", tags=["identity"])
async def get_my_consents(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await user_db_request(
        "GET", "user_consent_events", request.state.supabase_access_token,
        params={"select": "id,consent_type,policy_version,decision,source,idempotency_key,recorded_at", "user_id": f"eq.{user['id']}", "order": "recorded_at.desc,id.desc", "limit": "100"},
    )
    policy_versions = {
        consent_type: (os.getenv(env_name, "").strip() or None)
        for consent_type, env_name in CONSENT_POLICY_VERSION_ENV.items()
    }
    return {"items": rows, "current_policy_versions": policy_versions}


@app.post("/v1/me/consents", status_code=201, tags=["identity"])
async def record_my_consent(payload: ConsentCreate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    # The API validates the server-configured approved version. The service-only
    # RPC persists the append-only event; authenticated clients cannot write the
    # consent tables directly or forge policy versions through PostgREST.
    policy_version = require_current_consent_policy_version(payload.consent_type, payload.policy_version)
    if not payload.granted and payload.consent_type != "product_updates":
        raise HTTPException(
            status_code=409,
            detail={"code": "REQUIRED_POLICY_WITHDRAWAL_NOT_SUPPORTED", "message": "Persetujuan Terms of Service dan Privacy Policy tidak dapat dicabut melalui kontrol pembaruan produk."},
        )
    decision = "granted" if payload.granted else "revoked"
    idempotency_key = request.headers.get("Idempotency-Key", "").strip() or uuid.uuid4().hex
    if not re.fullmatch(r"[A-Za-z0-9._:-]{8,128}", idempotency_key):
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_IDEMPOTENCY_KEY", "message": "Idempotency-Key harus 8–128 karakter alfanumerik atau . _ : -."},
        )
    rows = await service_db_request(
        "record_account_consent_event_for_actor",
        body={
            "p_actor_user_id": user["id"],
            "p_consent_type": payload.consent_type,
            "p_policy_version": policy_version,
            "p_decision": decision,
            "p_source": payload.source,
            "p_idempotency_key": idempotency_key,
        },
    )
    if not isinstance(rows, list) or len(rows) != 1:
        raise HTTPException(status_code=409, detail={"code": "CONSENT_NOT_RECORDED", "message": "Persetujuan tidak dapat dicatat atau kunci idempotensi bertentangan dengan permintaan sebelumnya."})
    return {"consent": rows[0], "idempotency_key": idempotency_key}


@app.post("/v1/me/deactivation-request", tags=["identity"])
async def request_account_deactivation(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await user_db_request(
        "POST", "rpc/request_account_deactivation", request.state.supabase_access_token,
        body={},
    )
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "PROFILE_NOT_FOUND", "message": "Profil tidak ditemukan."})
    return {"profile": rows[0], "message": "Permintaan penonaktifan akun tercatat. Akun belum dihapus."}


async def _drain_social_graph_outbox(*, batch_size: int = 1) -> int:
    """Best-effort inline drain after a committed graph mutation."""
    worker: OutboxWorker | None = None
    try:
        worker = OutboxWorker()
        worker.batch_size = max(1, min(batch_size, 10))
        return await worker.process_batch()
    except Exception:
        logger.exception("social graph outbox inline drain failed")
        return 0
    finally:
        if worker is not None:
            await worker.client.aclose()


@app.get("/internal/cron/platform-lifecycle", tags=["internal"], include_in_schema=False)
async def run_platform_lifecycle_cron(request: Request) -> dict[str, Any]:
    """Single daily Hobby-plan cron; each consumer executes a bounded leased batch."""
    secret = os.getenv("CRON_SECRET", "")
    authorization = request.headers.get("authorization", "")
    if not secret:
        raise HTTPException(status_code=503, detail={"code": "CRON_NOT_CONFIGURED", "message": "Cron secret belum dikonfigurasi."})
    if not hmac.compare_digest(authorization, f"Bearer {secret}"):
        raise HTTPException(status_code=401, detail={"code": "CRON_UNAUTHORIZED", "message": "Akses cron tidak diizinkan."})
    graph_processed = await _drain_social_graph_outbox(batch_size=5)
    wp04 = await run_wp04_vercel_batches()
    return {
        "ok": True,
        "mode": "vercel-cron-bounded-batch",
        "social_graph_outbox": {"claimed": graph_processed},
        "wp04": wp04,
    }


@app.get("/v1/me/social-graph", tags=["social"])
async def get_my_social_graph(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """Return only the caller's relationship edges and owner-private interest preferences."""
    token = request.state.supabase_access_token
    outgoing = await user_db_request(
        "GET", "social_edges", token,
        params={"select": "id,target_user_id,actor_node_type,target_node_type,actor_agent_id,target_agent_id,edge_type,status,created_at",
                "actor_user_id": f"eq.{user['id']}", "order": "created_at.desc", "limit": "500"},
    )
    incoming_followers = await user_db_request(
        "GET", "social_edges", token,
        params={"select": "id,actor_user_id,actor_node_type,target_node_type,actor_agent_id,target_agent_id,edge_type,status,created_at",
                "target_user_id": f"eq.{user['id']}", "edge_type": "eq.follow",
                "status": "eq.active", "order": "created_at.desc", "limit": "500"},
    )
    incoming_blocks = await user_db_request(
        "GET", "social_edges", token,
        params={"select": "id,actor_user_id,actor_node_type,target_node_type,actor_agent_id,target_agent_id,edge_type,status,created_at",
                "target_user_id": f"eq.{user['id']}", "edge_type": "eq.block",
                "status": "eq.active", "order": "created_at.desc", "limit": "500"},
    )
    incoming_requests = await user_db_request(
        "GET", "social_edges", token,
        params={"select": "id,actor_user_id,actor_node_type,target_node_type,actor_agent_id,target_agent_id,edge_type,status,created_at",
                "target_user_id": f"eq.{user['id']}", "edge_type": "eq.follow",
                "status": "eq.requested", "order": "created_at.desc", "limit": "500"},
    )
    interests = await user_db_request(
        "GET", "user_interests", token,
        params={"select": "interest_key,preference,created_at,updated_at",
                "user_id": f"eq.{user['id']}", "order": "interest_key.asc", "limit": "500"},
    )
    active_follows = sum(1 for edge in outgoing if edge.get("edge_type") == "follow" and edge.get("status") == "active")
    pending_follows = sum(1 for edge in outgoing if edge.get("edge_type") == "follow" and edge.get("status") == "requested")
    blocks = sum(1 for edge in outgoing if edge.get("edge_type") == "block" and edge.get("status") == "active")
    mutes = sum(1 for edge in outgoing if edge.get("edge_type") == "mute" and edge.get("status") == "active")
    return {
        "outgoing": outgoing,
        "incoming_followers": incoming_followers,
        "incoming_requests": incoming_requests,
        "blocked_by": incoming_blocks,
        "interests": interests,
        "summary": {
            "following": active_follows,
            "followers": len(incoming_followers),
            "pending_follow_requests": pending_follows + len(incoming_requests),
            "blocked": blocks,
            "muted": mutes,
            "interests": len(interests),
            "truncated": any(len(items) >= 500 for items in (outgoing, incoming_followers, incoming_blocks, incoming_requests, interests)),
        },
        "contract_version": 2,
    }

@app.post("/v1/me/social-edges", status_code=201, tags=["social"])
async def create_my_social_edge(payload: SocialEdgeCreate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if str(payload.target_user_id) == str(user["id"]):
        raise HTTPException(status_code=422, detail={"code": "SOCIAL_EDGE_SELF_TARGET", "message": "Relasi sosial tidak dapat ditujukan ke akun sendiri."})

    token = request.state.supabase_access_token
    edge_filter = {
        "select": "id,actor_user_id,target_user_id,actor_node_type,target_node_type,actor_agent_id,target_agent_id,edge_type,status,created_at",
        "actor_user_id": f"eq.{user['id']}",
        "actor_node_type": "eq.human",
        "actor_agent_id": "is.null",
        "target_user_id": f"eq.{payload.target_user_id}",
        "target_node_type": "eq.human",
        "target_agent_id": "is.null",
        "edge_type": f"eq.{payload.edge_type}",
        "limit": "1",
    }

    # The database unique key is the final concurrency guard. Read-before-write
    # gives normal retries a stable result; a concurrent unique conflict is
    # reconciled by reading the winning row instead of surfacing a false failure.
    existing = await user_db_request("GET", "social_edges", token, params=edge_filter)
    if existing:
        return JSONResponse(status_code=200, content={
            "edge": existing[0],
            "idempotent_replay": True,
            "outcome": _social_edge_outcome(existing[0]),
        })

    # The database policy trigger is authoritative for active actors, target
    # privacy, reciprocal blocks and Agent ownership. Keep only the UX-friendly
    # missing-profile lookup; never submit client-selected status or mutate tables.
    if payload.edge_type == "follow":
        target_profiles = await user_db_request("GET", "profiles", token, params={
            "select": "id,visibility,account_status",
            "id": f"eq.{payload.target_user_id}",
            "limit": "1",
        })
        target_profile = target_profiles[0] if target_profiles else None
        if (
            not target_profile
            or target_profile.get("visibility") not in {"public", "private"}
            or target_profile.get("account_status", "active") != "active"
        ):
            raise HTTPException(status_code=404, detail={
                "code": "PUBLIC_PROFILE_NOT_FOUND",
                "message": "Akun tidak ditemukan.",
            })

    try:
        rows = await service_db_request("create_social_edge_for_actor", body={
            "p_actor_user_id": str(user["id"]), "p_target_user_id": str(payload.target_user_id),
            "p_actor_node_type": "human", "p_target_node_type": "human",
            "p_actor_agent_id": None, "p_target_agent_id": None,
            "p_edge_type": payload.edge_type, "p_idempotency_key": None,
        })
    except HTTPException as exc:
        if exc.status_code != 409:
            raise
        existing = await user_db_request("GET", "social_edges", token, params=edge_filter)
        if not existing:
            raise
        return JSONResponse(status_code=200, content={
            "edge": existing[0],
            "idempotent_replay": True,
            "outcome": _social_edge_outcome(existing[0]),
        })

    if not rows:
        raise HTTPException(status_code=409, detail={"code": "SOCIAL_EDGE_NOT_RECORDED", "message": "Relasi sosial tidak dapat disimpan."})
    await _drain_social_graph_outbox(batch_size=1)
    return {
        "edge": rows[0],
        "idempotent_replay": False,
        "outcome": _social_edge_outcome(rows[0]),
    }


def _social_edge_outcome(edge: dict[str, Any]) -> str:
    edge_type = edge.get("edge_type")
    if edge_type == "follow":
        return "follow_request_created" if edge.get("status") == "requested" else "follow_active"
    if edge_type == "block":
        return "user_blocked"
    if edge_type == "mute":
        return "user_muted"
    return "social_edge_created"


@app.post("/v1/me/follow-requests/{edge_id}/accept", tags=["social"])
async def accept_my_follow_request(edge_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await service_db_request("accept_social_follow_for_actor", body={
        "p_actor_user_id": str(user["id"]), "p_edge_id": str(edge_id),
    })
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "FOLLOW_REQUEST_NOT_FOUND", "message": "Permintaan mengikuti tidak ditemukan atau sudah diproses."})
    await _drain_social_graph_outbox(batch_size=1)
    return {"edge": rows[0]}


@app.delete("/v1/me/follow-requests/{edge_id}", tags=["social"])
async def reject_my_follow_request(edge_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await service_db_request("reject_social_follow_for_actor", body={
        "p_actor_user_id": str(user["id"]), "p_edge_id": str(edge_id),
    })
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "FOLLOW_REQUEST_NOT_FOUND", "message": "Permintaan mengikuti tidak ditemukan atau sudah diproses."})
    await _drain_social_graph_outbox(batch_size=1)
    return {"removed": rows[0]}


@app.delete("/v1/me/social-edges/{target_user_id}/{edge_type}", tags=["social"])
async def delete_my_social_edge(target_user_id: uuid.UUID, edge_type: Literal["follow", "block", "mute"], request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if str(target_user_id) == str(user["id"]):
        raise HTTPException(status_code=422, detail={"code": "SOCIAL_EDGE_SELF_TARGET", "message": "Relasi sosial tidak valid."})
    edge_rows = await user_db_request(
        "GET", "social_edges", request.state.supabase_access_token,
        params={"actor_user_id": f"eq.{user['id']}", "actor_node_type": "eq.human", "actor_agent_id": "is.null",
                "target_user_id": f"eq.{target_user_id}", "target_node_type": "eq.human", "target_agent_id": "is.null",
                "edge_type": f"eq.{edge_type}", "select": "id,target_user_id,edge_type", "limit": "1"},
    )
    if not edge_rows:
        raise HTTPException(status_code=404, detail={"code": "SOCIAL_EDGE_NOT_FOUND", "message": "Relasi sosial tidak ditemukan."})
    rows = await service_db_request("remove_social_edge_for_actor", body={
        "p_actor_user_id": str(user["id"]), "p_edge_id": str(edge_rows[0]["id"]),
    })
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "SOCIAL_EDGE_NOT_FOUND", "message": "Relasi sosial tidak ditemukan."})
    await _drain_social_graph_outbox(batch_size=1)
    return {"removed": rows[0]}


@app.get("/v1/organizations", tags=["organizations"])
async def list_organizations(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    return {"items": await organization_service.list_for_actor(actor)}


@app.post("/v1/organizations", status_code=201, tags=["organizations"])
async def create_organization(
    payload: OrganizationCreate,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    organization = await organization_service.create(actor, name=payload.name, slug=payload.slug)
    return {"organization": organization}


@app.get("/v1/organizations/{organization_id}/memberships", tags=["organizations"])
async def list_organization_memberships(
    organization_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    actor_membership = await require_organization_membership(
        request, str(organization_id), actor.user_id
    )
    items = await organization_service.list_memberships(
        actor, str(organization_id), actor_membership
    )
    return {"items": items}


@app.post("/v1/organizations/{organization_id}/memberships", status_code=201, tags=["organizations"])
async def add_organization_membership(
    organization_id: uuid.UUID,
    payload: OrganizationMemberCreate,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    await require_organization_membership(
        request, str(organization_id), actor.user_id, allowed_roles={"owner", "admin"}
    )
    membership = await organization_service.add_member(
        actor,
        organization_id=str(organization_id),
        target_user_id=str(payload.user_id),
        role=payload.role,
    )
    return {"membership": membership}


@app.patch("/v1/organizations/{organization_id}/memberships/{member_user_id}", tags=["organizations"])
async def update_organization_membership_role(
    organization_id: uuid.UUID,
    member_user_id: uuid.UUID,
    payload: OrganizationMemberRoleUpdate,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    await require_organization_membership(
        request, str(organization_id), actor.user_id, allowed_roles={"owner"}
    )
    membership = await organization_service.update_member_role(
        actor,
        organization_id=str(organization_id),
        target_user_id=str(member_user_id),
        role=payload.role,
    )
    return {"membership": membership}


@app.delete("/v1/organizations/{organization_id}/memberships/{member_user_id}")
async def remove_organization_membership(
    organization_id: uuid.UUID,
    member_user_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    actor = OrganizationActor.from_request(request, user)
    await require_organization_membership(
        request, str(organization_id), actor.user_id, allowed_roles={"owner", "admin"}
    )
    await organization_service.remove_member(
        actor, organization_id=str(organization_id), target_user_id=str(member_user_id)
    )
    return {"removed": True}



# ENG-P04 — AI Agent identity is separate from the signed-in Human identity.
_AGENT_CONFIG_MAX_BYTES = 16 * 1024
_AGENT_CONFIG_MAX_DEPTH = 8
_AGENT_CONFIG_MAX_NODES = 256


def _validate_catalog_skill_selection(persona: dict[str, Any] | None) -> None:
    """Validate selected catalog metadata without treating it as runtime authority."""
    if not persona or "allpha_skill_key" not in persona:
        return
    key = persona.get("allpha_skill_key")
    if not isinstance(key, str):
        raise HTTPException(status_code=422, detail={"code": "AGENT_SKILL_CATALOG_KEY_INVALID", "message": "Skill yang dipilih tidak terdapat pada katalog Allpha."})
    catalog_item = get_skill_catalog_item(key)
    expected_source = get_skill_catalog_source(key)
    if catalog_item is None or expected_source is None:
        raise HTTPException(status_code=422, detail={"code": "AGENT_SKILL_CATALOG_KEY_INVALID", "message": "Skill yang dipilih tidak terdapat pada katalog Allpha."})
    if persona.get("allpha_skill_catalog_version") != get_skill_catalog_version(key):
        raise HTTPException(status_code=422, detail={"code": "AGENT_SKILL_CATALOG_VERSION_INVALID", "message": "Versi katalog Skill tidak cocok; muat ulang katalog."})
    declared_source = persona.get("allpha_skill_source")
    if (expected_source == "agency-agents" and declared_source != expected_source) or (declared_source is not None and declared_source != expected_source):
        raise HTTPException(status_code=422, detail={"code": "AGENT_SKILL_CATALOG_SOURCE_INVALID", "message": "Sumber katalog Skill tidak cocok dengan key yang dipilih."})
    expected_profile = catalog_item["character_profile"]
    if persona.get("character_profile") != expected_profile:
        raise HTTPException(status_code=422, detail={"code": "AGENT_CHARACTER_PROFILE_MISMATCH", "message": "Profil karakter harus sesuai dengan Skill yang dipilih."})


def _validate_agent_config(value: dict[str, Any] | None) -> dict[str, Any] | None:
    """Bound user-authored JSON configuration before storing it in Postgres."""
    if value is None:
        return None

    nodes = 0

    def walk(item: Any, depth: int) -> None:
        nonlocal nodes
        nodes += 1
        if nodes > _AGENT_CONFIG_MAX_NODES:
            raise ValueError("Konfigurasi Agent terlalu kompleks (maksimum 256 nilai).")
        if depth > _AGENT_CONFIG_MAX_DEPTH:
            raise ValueError("Konfigurasi Agent terlalu dalam (maksimum 8 tingkat).")
        if isinstance(item, dict):
            for key, child in item.items():
                if not isinstance(key, str):
                    raise ValueError("Kunci konfigurasi Agent harus berupa teks.")
                walk(child, depth + 1)
        elif isinstance(item, list):
            for child in item:
                walk(child, depth + 1)
        elif item is None or isinstance(item, (str, bool, int, float)):
            return
        else:
            raise ValueError("Konfigurasi Agent harus berisi nilai JSON yang valid.")

    walk(value, 1)
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError, UnicodeEncodeError) as exc:
        raise ValueError("Konfigurasi Agent harus berupa JSON yang valid.") from exc
    if len(encoded) > _AGENT_CONFIG_MAX_BYTES:
        raise ValueError("Konfigurasi Agent maksimal 16 KiB.")
    return value


class AgentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("persona", "boundaries")
    @classmethod
    def validate_config_size(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_agent_config(value)
    handle: str = Field(min_length=3, max_length=30, pattern=r"^[a-z0-9_]+$")
    display_name: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=1000)
    avatar_url: str | None = Field(default=None, max_length=2048)
    persona: dict[str, Any] = Field(default_factory=dict)
    disclosure: str = Field(default="", max_length=1000)
    boundaries: dict[str, Any] = Field(default_factory=dict)
    visibility: Literal["private", "public"] = "private"


class AgentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("persona", "boundaries")
    @classmethod
    def validate_config_size(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _validate_agent_config(value)

    handle: str | None = Field(default=None, min_length=3, max_length=30, pattern=r"^[a-z0-9_]+$")
    display_name: str | None = Field(default=None, min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=1000)
    avatar_url: str | None = Field(default=None, max_length=2048)
    persona: dict[str, Any] | None = None
    disclosure: str | None = Field(default=None, max_length=1000)
    boundaries: dict[str, Any] | None = None
    visibility: Literal["private", "public"] | None = None
    status: Literal["draft", "active", "archived"] | None = None
    public_owner_attribution: bool | None = None


class AgentPublish(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)
    public_owner_attribution: bool = False


class AgentRevokePublication(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)


class AgentOwnershipTransferCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    recipient_user_id: uuid.UUID
    idempotency_key: str = Field(min_length=8, max_length=160)


class AgentOwnershipTransferResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accept: bool


class AgentSkillInstallRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_agent_id: uuid.UUID
    source_skill_id: uuid.UUID
    source_version: int = Field(ge=1)
    accept_license: bool
    idempotency_key: str = Field(min_length=8, max_length=160)


class AgentSkillInstallationRevoke(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=8, max_length=500)


_AGENT_FIELDS = "id,handle,display_name,description,avatar_url,persona,disclosure,boundaries,visibility,status,created_by,created_at,updated_at,version,public_owner_attribution,published_at,revoked_at"


@app.get("/v1/agents", tags=["agents"])
async def list_my_agents(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    rows = await user_db_request(
        "GET", "agent_ownerships", request.state.supabase_access_token,
        params={
            "select": f"agent_id,ownership_role,status,created_at,agent:ai_agents({_AGENT_FIELDS})",
            "owner_user_id": f"eq.{user['id']}", "ownership_role": "eq.owner",
            "status": "eq.active", "order": "created_at.desc", "limit": "100",
        },
    )
    items = []
    for row in rows or []:
        agent = row.get("agent")
        if agent:
            items.append({**agent, "ownership": {
                "owner_user_id": user["id"], "role": row["ownership_role"],
                "status": row["status"], "since": row["created_at"],
            }})
    return {"items": items}


@app.post("/v1/agents", status_code=201, tags=["agents"])
async def create_my_agent(payload: AgentCreate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    # RPC derives the owner from auth.uid() and creates Agent + ownership atomically.
    _validate_catalog_skill_selection(payload.persona)
    result = await user_db_request(
        "POST", "rpc/create_ai_agent", request.state.supabase_access_token,
        body={
            "p_handle": payload.handle, "p_display_name": payload.display_name,
            "p_description": payload.description, "p_avatar_url": payload.avatar_url,
            "p_persona": payload.persona, "p_visibility": payload.visibility,
            "p_disclosure": payload.disclosure, "p_boundaries": payload.boundaries,
        },
    )
    if not result:
        raise HTTPException(status_code=500, detail={"code": "AGENT_CREATE_FAILED", "message": "Agent tidak dapat dibuat."})
    agent = result[0] if isinstance(result, list) else result
    return {"agent": agent, "ownership": {"owner_user_id": user["id"], "role": "owner", "status": "active"}}


@app.patch("/v1/agents/{agent_id}", tags=["agents"])
async def update_my_agent(agent_id: uuid.UUID, payload: AgentUpdate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "persona" in changes:
        _validate_catalog_skill_selection(changes["persona"])
    if not changes:
        raise HTTPException(status_code=422, detail={"code": "EMPTY_UPDATE", "message": "Tidak ada perubahan Agent."})
    token = request.state.supabase_access_token
    current = await user_db_request(
        "GET", "ai_agents", token,
        params={"select": _AGENT_FIELDS, "id": f"eq.{agent_id}", "limit": "1"},
    )
    if not current:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent tidak ditemukan."})
    result = await user_db_request(
        "POST", "rpc/update_my_ai_agent", token,
        body={
            "p_agent_id": str(agent_id),
            "p_expected_version": current[0]["version"],
            "p_changes": changes,
        },
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_VERSION_CONFLICT", "message": "Identitas Agent berubah. Muat ulang sebelum menyimpan."})
    agent = result[0] if isinstance(result, list) else result
    return {"agent": agent, "ownership": {"owner_user_id": user["id"], "role": "owner", "status": "active"}}


@app.post("/v1/agents/{agent_id}/publish", tags=["agents"])
async def publish_my_agent(agent_id: uuid.UUID, payload: AgentPublish, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await user_db_request(
        "POST", "rpc/publish_my_ai_agent", request.state.supabase_access_token,
        body={
            "p_agent_id": str(agent_id),
            "p_expected_version": payload.expected_version,
            "p_public_owner_attribution": payload.public_owner_attribution,
        },
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_VERSION_CONFLICT_OR_NOT_OWNED", "message": "Agent berubah atau tidak berada dalam kepemilikan Anda."})
    agent = result[0] if isinstance(result, list) else result
    return {"agent": agent, "ownership": {"owner_user_id": user["id"], "role": "owner", "status": "active"}}


@app.post("/v1/agents/{agent_id}/revoke-publication", tags=["agents"])
async def revoke_my_agent_publication(agent_id: uuid.UUID, payload: AgentRevokePublication, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await user_db_request(
        "POST", "rpc/revoke_my_ai_agent_publication", request.state.supabase_access_token,
        body={"p_agent_id": str(agent_id), "p_expected_version": payload.expected_version},
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_VERSION_CONFLICT_OR_NOT_OWNED", "message": "Agent berubah atau tidak berada dalam kepemilikan Anda."})
    agent = result[0] if isinstance(result, list) else result
    return {"agent": agent, "ownership": {"owner_user_id": user["id"], "role": "owner", "status": "active"}}


@app.get("/v1/agent-skills/publications", tags=["agents"])
async def list_public_agent_skill_publications(
    agent_id: uuid.UUID | None = None,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    params = {
        "select": "id,agent_id,slug,name,description,category,version,status,publication_terms,created_at,updated_at",
        "order": "updated_at.desc",
        "limit": str(min(max(1, limit), 100)),
        "offset": str(max(0, offset)),
    }
    if agent_id:
        params["agent_id"] = f"eq.{agent_id}"
    # Public Passport reads go through FastAPI's allow-listed projection. The
    # underlying view is service-role-only so anonymous clients cannot query it
    # directly or bypass this response contract.
    rows = await privileged_rest_request("GET", "agent_skill_publications", params=params)
    return {"items": rows or [], "limit": min(max(1, limit), 100), "offset": max(0, offset)}


@app.get("/v1/agents/{agent_id}/skill-installations", tags=["agents"])
async def list_agent_skill_installations(agent_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await service_db_request(
        "expire_agent_skill_installations",
        body={"p_agent_id": str(agent_id), "p_actor_user_id": user["id"]},
    )
    rows = await user_db_request(
        "GET", "agent_skill_installations", request.state.supabase_access_token,
        params={"select": "*", "agent_id": f"eq.{agent_id}", "order": "created_at.desc", "limit": "100"},
    )
    return {"items": rows or []}


@app.post("/v1/agents/{agent_id}/skills/install", status_code=201, tags=["agents"])
async def install_agent_skill(agent_id: uuid.UUID, payload: AgentSkillInstallRequest, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if not payload.accept_license:
        raise HTTPException(status_code=422, detail={"code": "SKILL_LICENSE_ACCEPTANCE_REQUIRED", "message": "Persetujuan lisensi Skill wajib diberikan sebelum instalasi."})
    result = await service_db_request(
        "install_agent_skill",
        body={
            "p_agent_id": str(agent_id),
            "p_source_agent_id": str(payload.source_agent_id),
            "p_source_skill_id": str(payload.source_skill_id),
            "p_source_version": payload.source_version,
            "p_accept_license": payload.accept_license,
            "p_idempotency_key": payload.idempotency_key,
            "p_actor_user_id": user["id"],
        },
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "SKILL_INSTALL_UNCONFIRMED", "message": "Instalasi Skill belum terkonfirmasi oleh database."})
    return result[0] if isinstance(result, list) else result


@app.post("/v1/agents/{agent_id}/skill-installations/{installation_id}/revoke", tags=["agents"])
async def revoke_agent_skill_installation(agent_id: uuid.UUID, installation_id: uuid.UUID, payload: AgentSkillInstallationRevoke, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await service_db_request(
        "revoke_agent_skill_installation",
        body={"p_agent_id": str(agent_id), "p_installation_id": str(installation_id),
              "p_reason": payload.reason, "p_actor_user_id": user["id"]},
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "SKILL_INSTALL_REVOCATION_UNCONFIRMED", "message": "Pencabutan instalasi Skill belum terkonfirmasi."})
    return result[0] if isinstance(result, list) else result


@app.get("/v1/agent-passports/{handle}", tags=["agents"])
async def get_public_agent_passport(handle: str) -> dict[str, Any]:
    # Anonymous access is restricted by column grants + RLS to active public Passport fields.
    import re
    if not re.fullmatch(r"[a-z0-9_]{3,30}", handle):
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Passport Agent tidak ditemukan."})
    rows = await user_db_request(
        "GET", "ai_agents", None,
        params={"select": "id,handle,display_name,description,avatar_url,disclosure,visibility,status,created_at,version,published_at,public_owner_attribution",
                "handle": f"eq.{handle}", "visibility": "eq.public", "status": "eq.active", "limit": "1"},
    )
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Passport Agent tidak ditemukan."})
    passport = rows[0]
    # Anonymous projection deliberately excludes instructions, schemas, tool dependencies,
    # permission scopes, budgets, tests, persona, boundaries, and ownership.
    skills = await user_db_request(
        "GET", "agent_skill_publications", None,
        params={"select": "id,slug,name,description,category,version,status,publication_terms,created_at,updated_at",
                "agent_id": f"eq.{passport['id']}", "order": "version.desc", "limit": "50"},
    )
    capabilities = await user_db_request(
        "GET", "agent_capabilities", None,
        params={"select": "id,capability_key,description,risk_level,status,created_at,updated_at",
                "agent_id": f"eq.{passport['id']}", "status": "eq.approved",
                "order": "created_at.desc", "limit": "50"},
    )
    owner_attribution = None
    if passport.get("public_owner_attribution"):
        owner_rows = await user_db_request(
            "POST", "rpc/get_public_agent_owner_attribution", None,
            body={"p_agent_id": passport["id"]},
        )
        if owner_rows:
            owner_attribution = owner_rows[0] if isinstance(owner_rows, list) else owner_rows
    return {"passport": passport, "owner_attribution": owner_attribution, "skills": skills or [], "capabilities": capabilities or []}


@app.get("/v1/agents/{agent_id}", tags=["agents"])
async def get_my_agent(agent_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = request.state.supabase_access_token
    ownership = await user_db_request(
        "GET", "agent_ownerships", token,
        params={"select": "agent_id,ownership_role,status,created_at", "agent_id": f"eq.{agent_id}",
                "owner_user_id": f"eq.{user['id']}", "ownership_role": "eq.owner", "status": "eq.active", "limit": "1"},
    )
    if not ownership:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent tidak ditemukan."})
    rows = await user_db_request(
        "GET", "ai_agents", token,
        params={"select": _AGENT_FIELDS, "id": f"eq.{agent_id}", "limit": "1"},
    )
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent tidak ditemukan."})
    owner = ownership[0]
    return {"agent": rows[0], "ownership": {"owner_user_id": user["id"], "role": owner["ownership_role"], "status": owner["status"], "since": owner["created_at"]}}


@app.get("/v1/agents/{agent_id}/versions", tags=["agents"])
async def list_my_agent_identity_versions(agent_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = request.state.supabase_access_token
    agent = await user_db_request(
        "GET", "ai_agents", token,
        params={"select": "id,version", "id": f"eq.{agent_id}", "limit": "1"},
    )
    if not agent:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent tidak ditemukan."})
    versions = await user_db_request(
        "GET", "agent_identity_versions", token,
        params={"select": "id,agent_id,version,event_type,snapshot,snapshot_sha256,recorded_at",
                "agent_id": f"eq.{agent_id}", "order": "version.desc", "limit": "50"},
    )
    return {"agent_id": str(agent_id), "current_version": agent[0]["version"], "items": versions or []}


@app.get("/v1/agent-ownership-transfers", tags=["agents"])
async def list_agent_ownership_transfers(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = request.state.supabase_access_token
    outgoing = await user_db_request(
        "GET", "agent_ownership_transfer_requests", token,
        params={"select": "*", "from_owner_user_id": f"eq.{user['id']}", "order": "created_at.desc", "limit": "100"},
    )
    incoming = await user_db_request(
        "GET", "agent_ownership_transfer_requests", token,
        params={"select": "*", "to_owner_user_id": f"eq.{user['id']}", "order": "created_at.desc", "limit": "100"},
    )
    return {"outgoing": outgoing or [], "incoming": incoming or []}


@app.post("/v1/agents/{agent_id}/ownership-transfers", status_code=201, tags=["agents"])
async def request_agent_ownership_transfer(agent_id: uuid.UUID, payload: AgentOwnershipTransferCreate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await user_db_request(
        "POST", "rpc/request_agent_ownership_transfer", request.state.supabase_access_token,
        body={
            "p_agent_id": str(agent_id),
            "p_recipient_user_id": str(payload.recipient_user_id),
            "p_idempotency_key": payload.idempotency_key,
        },
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_TRANSFER_NOT_CREATED", "message": "Permintaan transfer kepemilikan Agent tidak dapat dibuat."})
    return result[0] if isinstance(result, list) else result


@app.post("/v1/agent-ownership-transfers/{request_id}/respond", tags=["agents"])
async def respond_agent_ownership_transfer(request_id: uuid.UUID, payload: AgentOwnershipTransferResponse, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await user_db_request(
        "POST", "rpc/respond_agent_ownership_transfer", request.state.supabase_access_token,
        body={"p_request_id": str(request_id), "p_accept": payload.accept},
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_TRANSFER_RESPONSE_FAILED", "message": "Respons transfer kepemilikan Agent tidak dapat diproses."})
    return result[0] if isinstance(result, list) else result


@app.post("/v1/agent-ownership-transfers/{request_id}/cancel", tags=["agents"])
async def cancel_agent_ownership_transfer(request_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    result = await user_db_request(
        "POST", "rpc/cancel_agent_ownership_transfer", request.state.supabase_access_token,
        body={"p_request_id": str(request_id)},
    )
    if not result:
        raise HTTPException(status_code=409, detail={"code": "AGENT_TRANSFER_CANCEL_FAILED", "message": "Permintaan transfer kepemilikan Agent tidak dapat dibatalkan."})
    return result[0] if isinstance(result, list) else result


# ENG-P06 — owner-managed reusable Skills and declared capability requests.
_SKILL_FIELDS = "id,agent_id,created_by,slug,name,description,category,inputs_schema,outputs_schema,instructions,constraints,tool_dependencies,required_permission_scopes,model_requirements,budget_limits,tests,evaluation_rubric,provenance,version,changelog,publication_terms,status,created_at,updated_at"
_CAPABILITY_FIELDS = "id,agent_id,created_by,capability_key,description,required_permission_scopes,risk_level,status,created_at,updated_at"


class AgentSkillCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slug: str = Field(min_length=3, max_length=60, pattern=r"^[a-z0-9][a-z0-9_-]+$")
    name: str = Field(min_length=2, max_length=100)
    description: str = Field(default="", max_length=2000)
    category: str = Field(default="general", min_length=2, max_length=60)
    inputs_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})
    outputs_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})
    instructions: str = Field(default="", max_length=12000)
    constraints: dict[str, Any] = Field(default_factory=dict)
    tool_dependencies: list[str] = Field(default_factory=list, max_length=30)
    required_permission_scopes: list[str] = Field(default_factory=list, max_length=30)
    model_requirements: dict[str, Any] = Field(default_factory=dict)
    budget_limits: dict[str, Any] = Field(default_factory=lambda: {"max_runtime_seconds": 30, "max_tool_calls": 5})
    tests: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    evaluation_rubric: dict[str, Any] = Field(default_factory=dict)
    provenance: dict[str, Any] = Field(default_factory=dict)
    changelog: str = Field(default="", max_length=2000)
    publication_terms: dict[str, Any] = Field(default_factory=dict)

    @field_validator("inputs_schema", "outputs_schema", "constraints", "model_requirements", "budget_limits", "evaluation_rubric", "provenance", "publication_terms")
    @classmethod
    def validate_skill_objects(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_agent_config(value) or {}

    @field_validator("budget_limits")
    @classmethod
    def validate_skill_budget_limits(cls, value: dict[str, Any]) -> dict[str, Any]:
        _validate_agent_config(value)
        runtime = value.get("max_runtime_seconds", 30)
        calls = value.get("max_tool_calls", 5)
        if not isinstance(runtime, int) or isinstance(runtime, bool) or not 1 <= runtime <= 3600:
            raise ValueError("max_runtime_seconds must be an integer from 1 to 3600")
        if not isinstance(calls, int) or isinstance(calls, bool) or not 0 <= calls <= 100:
            raise ValueError("max_tool_calls must be an integer from 0 to 100")
        return value

    @field_validator("tests")
    @classmethod
    def validate_skill_tests(cls, value: list[dict[str, Any]]) -> list[dict[str, Any]]:
        for item in value:
            _validate_agent_config(item)
        return value


class AgentSkillUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=2, max_length=100)
    description: str | None = Field(default=None, max_length=2000)
    category: str | None = Field(default=None, min_length=2, max_length=60)
    inputs_schema: dict[str, Any] | None = None
    outputs_schema: dict[str, Any] | None = None
    instructions: str | None = Field(default=None, max_length=12000)
    constraints: dict[str, Any] | None = None
    tool_dependencies: list[str] | None = Field(default=None, max_length=30)
    required_permission_scopes: list[str] | None = Field(default=None, max_length=30)
    model_requirements: dict[str, Any] | None = None
    budget_limits: dict[str, Any] | None = None
    tests: list[dict[str, Any]] | None = Field(default=None, max_length=50)
    evaluation_rubric: dict[str, Any] | None = None
    provenance: dict[str, Any] | None = None
    changelog: str | None = Field(default=None, max_length=2000)
    publication_terms: dict[str, Any] | None = None
    # Status transitions are only available through the reviewed governance route.

    @field_validator("inputs_schema", "outputs_schema", "constraints", "model_requirements", "budget_limits", "evaluation_rubric", "provenance", "publication_terms")
    @classmethod
    def validate_optional_skill_objects(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _validate_agent_config(value) if value is not None else None

    @field_validator("budget_limits")
    @classmethod
    def validate_optional_skill_budget_limits(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        _validate_agent_config(value)
        runtime = value.get("max_runtime_seconds", 30)
        calls = value.get("max_tool_calls", 5)
        if not isinstance(runtime, int) or isinstance(runtime, bool) or not 1 <= runtime <= 3600:
            raise ValueError("max_runtime_seconds must be an integer from 1 to 3600")
        if not isinstance(calls, int) or isinstance(calls, bool) or not 0 <= calls <= 100:
            raise ValueError("max_tool_calls must be an integer from 0 to 100")
        return value

    @field_validator("tests")
    @classmethod
    def validate_optional_skill_tests(cls, value: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
        if value is not None:
            for item in value:
                _validate_agent_config(item)
        return value


class AgentSkillPublicationReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)
    snapshot_digest: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")
    reason: str = Field(min_length=8, max_length=500)


class AgentToolExecutionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool_key: str = Field(min_length=3, max_length=100, pattern=r"^[a-z][a-z0-9_.:-]+$")
    inputs: dict[str, Any] = Field(default_factory=dict)

    @field_validator("inputs")
    @classmethod
    def validate_tool_input_size(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_agent_config(value)


class AgentCapabilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    capability_key: str = Field(min_length=3, max_length=100, pattern=r"^[a-z][a-z0-9_.:-]+$")
    description: str = Field(default="", max_length=1000)
    required_permission_scopes: list[str] = Field(default_factory=list, max_length=30)
    risk_level: Literal["low", "medium", "high", "critical"] = "low"

class AgentCapabilityDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approved", "denied", "revoked"]
    reason: str = Field(min_length=8, max_length=500)


_capability_review_operator = require_operator_scope("platform:capabilities.review")


async def _require_agent_owner(agent_id: uuid.UUID, request: Request, user: dict[str, Any]) -> str:
    token = request.state.supabase_access_token
    ownership = await user_db_request(
        "GET", "agent_ownerships", token,
        params={"select": "agent_id", "agent_id": f"eq.{agent_id}",
                "owner_user_id": f"eq.{user['id']}", "ownership_role": "eq.owner",
                "status": "eq.active", "limit": "1"},
    )
    if not ownership:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent tidak ditemukan."})
    return token


@app.get("/v1/tools", tags=["agent-tools"])
async def get_tool_registry(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    """List tools with concrete handlers; listing them does not grant permission."""
    return {"items": list_tools(), "runtime_mode": "owner_preview_only", "agent_autonomy_enabled": False}


@app.get("/v1/agents/{agent_id}/skills", tags=["agent-studio"])
async def list_agent_skills(agent_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    rows = await user_db_request(
        "GET", "agent_skills", token,
        params={"select": _SKILL_FIELDS, "agent_id": f"eq.{agent_id}",
                "order": "updated_at.desc", "limit": "100"},
    )
    return {"items": rows or []}


@app.post("/v1/agents/{agent_id}/skills", status_code=201, tags=["agent-studio"])
async def create_agent_skill(agent_id: uuid.UUID, payload: AgentSkillCreate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    try:
        validate_tool_dependencies(payload.tool_dependencies)
    except UnknownToolError as exc:
        raise HTTPException(status_code=422, detail={"code": "UNKNOWN_TOOL_DEPENDENCY", "message": f"Tool tidak terdaftar atau tidak memiliki handler: {exc}"}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_TOOL_DEPENDENCIES", "message": str(exc)}) from exc
    body = payload.model_dump()
    body.update({"agent_id": str(agent_id), "created_by": user["id"], "status": "draft", "version": 1})
    rows = await user_db_request("POST", "agent_skills", token, params={"select": _SKILL_FIELDS},
                                 body=body, prefer="return=representation")
    if not rows:
        raise HTTPException(status_code=500, detail={"code": "SKILL_CREATE_FAILED", "message": "Skill tidak dapat dibuat."})
    return {"skill": rows[0]}


@app.patch("/v1/agents/{agent_id}/skills/{skill_id}", tags=["agent-studio"])
async def update_agent_skill(agent_id: uuid.UUID, skill_id: uuid.UUID, payload: AgentSkillUpdate, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise HTTPException(status_code=422, detail={"code": "EMPTY_UPDATE", "message": "Tidak ada perubahan Skill."})
    current = await user_db_request(
        "GET", "agent_skills", token,
        params={"select": _SKILL_FIELDS, "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "limit": "1"},
    )
    if not current:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "Skill tidak ditemukan."})
    if current[0].get("status") != "draft":
        raise HTTPException(status_code=409, detail={"code": "SKILL_CONTENT_IMMUTABLE", "message": "Skill yang published/archived tidak dapat diubah; buat draft versi baru dan tinjau ulang sebelum publikasi."})
    changes["version"] = int(current[0].get("version") or 1) + 1
    rows = await user_db_request(
        "PATCH", "agent_skills", token,
        params={"id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}",
                "status": "eq.draft", "version": f"eq.{int(current[0].get('version') or 1)}",
                "select": _SKILL_FIELDS},
        body=changes, prefer="return=representation",
    )
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "SKILL_VERSION_CHANGED", "message": "Draft berubah bersamaan; muat ulang versi terbaru."})
    return {"skill": rows[0]}


@app.post("/v1/agents/{agent_id}/skills/{skill_id}/draft", status_code=201, tags=["agent-studio"])
async def create_agent_skill_draft_version(
    agent_id: uuid.UUID,
    skill_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Open a new owner-controlled draft while retaining the last published snapshot."""
    token = await _require_agent_owner(agent_id, request, user)
    current = await user_db_request("GET", "agent_skills", token, params={
        "select": _SKILL_FIELDS, "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "limit": "1",
    })
    if not current:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "Skill tidak ditemukan."})
    skill = current[0]
    status = skill.get("status")
    if status not in {"published", "archived"}:
        raise HTTPException(status_code=409, detail={"code": "SKILL_DRAFT_ALREADY_OPEN", "message": "Skill sudah memiliki draft aktif."})
    based_on_version = int(skill.get("version") or 0)
    rows = await user_db_request("PATCH", "agent_skills", token, params={
        "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}",
        "status": f"eq.{status}", "version": f"eq.{based_on_version}", "select": _SKILL_FIELDS,
    }, body={"status": "draft"}, prefer="return=representation")
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "SKILL_VERSION_CHANGED", "message": "Skill berubah bersamaan; muat ulang versi terbaru."})
    return {"skill": rows[0], "based_on_version": based_on_version,
            "draft_version": int(rows[0].get("version") or 0)}


@app.post("/v1/admin/agents/{agent_id}/skills/{skill_id}/publish", tags=["agent-studio-governance"])
async def publish_agent_skill(
    agent_id: uuid.UUID,
    skill_id: uuid.UUID,
    payload: AgentSkillPublicationReview,
    request: Request,
    operator: dict[str, Any] = Depends(require_operator_scope("platform:capabilities.review.high_risk")),
) -> dict[str, Any]:
    """Publish only after an explicit, audited operator review of an immutable version."""
    current = await privileged_rest_request("GET", "agent_skills", params={
        "select": _SKILL_FIELDS, "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "limit": "1"})
    if not current:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "Skill tidak ditemukan."})
    skill = current[0]
    if skill.get("status") != "draft":
        raise HTTPException(status_code=409, detail={"code": "SKILL_NOT_DRAFT", "message": "Hanya Skill draft yang dapat dipublikasikan."})
    if int(skill.get("version") or 0) != payload.expected_version:
        raise HTTPException(status_code=409, detail={"code": "SKILL_VERSION_CHANGED", "message": "Versi berubah; tinjau snapshot terbaru."})
    snapshots = await privileged_rest_request("GET", "agent_skill_versions", params={
        "select": "id,skill_id,agent_id,version,snapshot", "skill_id": f"eq.{skill_id}",
        "agent_id": f"eq.{agent_id}", "version": f"eq.{payload.expected_version}", "limit": "1"})
    if not snapshots or not isinstance(snapshots[0].get("snapshot"), dict):
        raise HTTPException(status_code=409, detail={"code": "SKILL_SNAPSHOT_MISSING", "message": "Snapshot immutable tidak tersedia."})
    snapshot = snapshots[0]["snapshot"]
    encoded = json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    digest = hashlib.sha256(encoded).hexdigest()
    if digest != payload.snapshot_digest:
        raise HTTPException(status_code=409, detail={"code": "SKILL_SNAPSHOT_DIGEST_MISMATCH", "message": "Digest snapshot tidak cocok."})
    if (snapshot.get("id") != str(skill_id) or snapshot.get("agent_id") != str(agent_id)
            or snapshot.get("created_by") != skill.get("created_by")
            or int(snapshot.get("version") or 0) != payload.expected_version
            or snapshot.get("status") != "draft"):
        raise HTTPException(status_code=409, detail={"code": "SKILL_SNAPSHOT_IDENTITY_MISMATCH", "message": "Identitas atau status snapshot draft tidak cocok."})
    if not isinstance(snapshot.get("tests"), list) or not snapshot["tests"]:
        raise HTTPException(status_code=422, detail={"code": "SKILL_REVIEW_TESTS_REQUIRED", "message": "Evaluation tests wajib tersedia."})
    if not isinstance(snapshot.get("evaluation_rubric"), dict) or not snapshot["evaluation_rubric"]:
        raise HTTPException(status_code=422, detail={"code": "SKILL_REVIEW_RUBRIC_REQUIRED", "message": "Rubrik evaluasi wajib tersedia."})
    if not isinstance(snapshot.get("publication_terms"), dict) or not snapshot["publication_terms"]:
        raise HTTPException(status_code=422, detail={"code": "SKILL_PUBLICATION_TERMS_REQUIRED", "message": "Ketentuan publikasi wajib tersedia."})
    audit = {"agent_id": str(agent_id), "version": payload.expected_version, "snapshot_digest": digest, "reason": payload.reason}
    await write_operator_audit(request, actor_user_id=operator["id"], action="agent.skill.publish",
        outcome="attempted", resource_type="agent_skill", resource_id=str(skill_id), metadata=audit)
    rows = await privileged_rest_request("PATCH", "agent_skills", params={
        "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "status": "eq.draft",
        "version": f"eq.{payload.expected_version}", "select": "*"},
        body={"status": "published", "updated_at": datetime.now(timezone.utc).isoformat()},
        prefer="return=representation")
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "SKILL_PUBLICATION_CONFLICT", "message": "Skill berubah saat review; publikasi ditolak."})
    published_skill = rows[0]
    published_version = int(published_skill.get("version") or 0)
    published_encoded = json.dumps(published_skill, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    published_digest = hashlib.sha256(published_encoded).hexdigest()
    await write_operator_audit(request, actor_user_id=operator["id"], action="agent.skill.publish",
        outcome="allowed", resource_type="agent_skill", resource_id=str(skill_id),
        metadata={**audit, "published_version": published_version, "published_snapshot_digest": published_digest})
    return {"skill": published_skill, "published_version": published_version,
            "snapshot_digest": published_digest, "reviewed_draft_version": payload.expected_version,
            "reviewed_draft_digest": digest, "reviewed_by": operator["id"], "publication_authorized": True}


@app.get("/v1/agents/{agent_id}/skills/{skill_id}/versions", tags=["agent-studio"])
async def list_agent_skill_versions(
    agent_id: uuid.UUID,
    skill_id: uuid.UUID,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    skill = await user_db_request(
        "GET", "agent_skills", token,
        params={"select": "id", "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "limit": "1"},
    )
    if not skill:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "Skill tidak ditemukan."})
    versions = await user_db_request(
        "GET", "agent_skill_versions", token,
        params={"select": "id,skill_id,agent_id,version,created_by,snapshot,created_at",
                "skill_id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}",
                "order": "version.desc", "limit": "50"},
    )
    return {"items": versions or []}


@app.post("/v1/agents/{agent_id}/skills/{skill_id}/execute-tool", tags=["agent-tools"])
async def execute_skill_tool(
    agent_id: uuid.UUID,
    skill_id: uuid.UUID,
    payload: AgentToolExecutionRequest,
    request: Request,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    """Run one registered low-risk handler as an owner preview, not autonomous Agent runtime."""
    token = await _require_agent_owner(agent_id, request, user)
    rows = await user_db_request(
        "GET", "agent_skills", token,
        params={"select": "id,tool_dependencies,budget_limits,status", "id": f"eq.{skill_id}", "agent_id": f"eq.{agent_id}", "limit": "1"},
    )
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "Skill tidak ditemukan."})
    skill = rows[0]
    try:
        validate_tool_dependencies(skill.get("tool_dependencies") or [])
        registered = {item["key"]: item for item in list_tools()}
        tool = registered.get(payload.tool_key)
        if tool is None:
            raise UnknownToolError(payload.tool_key)
        if payload.tool_key not in (skill.get("tool_dependencies") or []):
            raise HTTPException(status_code=403, detail={"code": "TOOL_NOT_DECLARED", "message": "Tool harus tercantum pada dependensi Skill."})
        budget = skill.get("budget_limits") or {}
        if int(budget.get("max_tool_calls", 5)) < 1:
            raise HTTPException(status_code=422, detail={"code": "TOOL_BUDGET_EXHAUSTED", "message": "Budget Skill tidak mengizinkan pemanggilan tool."})
        result = execute_tool(payload.tool_key, payload.inputs)
    except UnknownToolError as exc:
        raise HTTPException(status_code=422, detail={"code": "UNKNOWN_TOOL_DEPENDENCY", "message": f"Tool tidak terdaftar atau tidak memiliki handler: {exc}"}) from exc
    except ToolInputError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_TOOL_INPUT", "message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_TOOL_DEPENDENCIES", "message": str(exc)}) from exc
    return {"tool_key": payload.tool_key, "tool_version": tool["version"], "result": result, "execution_mode": "owner_preview", "agent_runtime_authorized": False}


@app.get("/v1/agents/{agent_id}/capabilities", tags=["agent-studio"])
async def list_agent_capabilities(agent_id: uuid.UUID, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    rows = await user_db_request(
        "GET", "agent_capabilities", token,
        params={"select": _CAPABILITY_FIELDS, "agent_id": f"eq.{agent_id}",
                "order": "created_at.desc", "limit": "100"},
    )
    return {"items": rows or []}


@app.post("/v1/agents/{agent_id}/capabilities", status_code=201, tags=["agent-studio"])
async def request_agent_capability(agent_id: uuid.UUID, payload: AgentCapabilityRequest, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    token = await _require_agent_owner(agent_id, request, user)
    body = payload.model_dump()
    body.update({"agent_id": str(agent_id), "created_by": user["id"], "status": "requested"})
    rows = await user_db_request("POST", "agent_capabilities", token, params={"select": _CAPABILITY_FIELDS},
                                 body=body, prefer="return=representation")
    if not rows:
        raise HTTPException(status_code=500, detail={"code": "CAPABILITY_REQUEST_FAILED", "message": "Permintaan capability tidak dapat disimpan."})
    return {"capability": rows[0], "runtime_authorized": False}


@app.get("/v1/admin/agent-capabilities", tags=["agent-studio-governance"])
async def list_agent_capability_reviews(
    request: Request,
    status: Literal["requested", "approved", "denied", "revoked"] = "requested",
    risk_level: Literal["low", "medium", "high", "critical"] | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    operator: dict[str, Any] = Depends(_capability_review_operator),
) -> dict[str, Any]:
    params = {
        "select": "id,agent_id,created_by,capability_key,description,required_permission_scopes,risk_level,status,reviewed_by,reviewed_at,review_reason,policy_version,runtime_policy_id,created_at,updated_at",
        "status": f"eq.{status}", "order": "created_at.asc", "limit": str(limit),
    }
    if risk_level:
        params["risk_level"] = f"eq.{risk_level}"
    rows = await privileged_rest_request("GET", "agent_capabilities", params=params)
    await write_operator_audit(
        request, actor_user_id=operator["id"], action="agent.capability.review.list",
        outcome="allowed", resource_type="agent_capability",
        metadata={"status": status, "risk_level": risk_level, "limit": limit, "result_count": len(rows or [])},
    )
    return {"items": rows or [], "limit": limit, "status": status}


@app.post("/v1/admin/agent-capabilities/{capability_id}/decision", tags=["agent-studio-governance"])
async def decide_agent_capability(
    capability_id: uuid.UUID,
    payload: AgentCapabilityDecision,
    request: Request,
    operator: dict[str, Any] = Depends(_capability_review_operator),
) -> dict[str, Any]:
    current = await privileged_rest_request(
        "GET", "agent_capabilities",
        params={"select": "id,agent_id,created_by,capability_key,description,required_permission_scopes,risk_level,status",
                "id": f"eq.{capability_id}", "limit": "1"},
    )
    if not current:
        raise HTTPException(status_code=404, detail={"code": "CAPABILITY_NOT_FOUND", "message": "Permintaan capability tidak ditemukan."})
    capability = current[0]
    risk_level = capability.get("risk_level")
    if risk_level in ("high", "critical") and "platform:capabilities.review.high_risk" not in operator.get("scopes", []):
        await write_operator_audit(
            request, actor_user_id=operator["id"], action="agent.capability.review.denied",
            outcome="denied", resource_type="agent_capability", resource_id=str(capability_id),
            metadata={"agent_id": capability.get("agent_id"), "capability_key": capability.get("capability_key"),
                      "risk_level": risk_level, "decision": payload.decision, "reason": "high_risk_scope_missing"},
        )
        raise HTTPException(status_code=403, detail={"code": "HIGH_RISK_REVIEW_SCOPE_REQUIRED", "message": "Capability berisiko tinggi memerlukan scope review khusus."})
    expected_status = "approved" if payload.decision == "revoked" else "requested"
    if capability.get("status") != expected_status:
        await write_operator_audit(
            request, actor_user_id=operator["id"], action="agent.capability.review.conflict",
            outcome="denied", resource_type="agent_capability", resource_id=str(capability_id),
            metadata={"current_status": capability.get("status"), "requested_decision": payload.decision},
        )
        raise HTTPException(status_code=409, detail={"code": "CAPABILITY_REVIEW_CONFLICT", "message": "Status capability telah berubah atau keputusan tidak sesuai lifecycle."})
    body = {"status": payload.decision, "reviewed_by": operator["id"],
            "reviewed_at": datetime.now(timezone.utc).isoformat(), "review_reason": payload.reason}
    rows = await privileged_rest_request(
        "PATCH", "agent_capabilities",
        params={"id": f"eq.{capability_id}", "status": f"eq.{expected_status}",
                "select": "id,agent_id,created_by,capability_key,description,required_permission_scopes,risk_level,status,reviewed_by,reviewed_at,review_reason,policy_version,runtime_policy_id,created_at,updated_at"},
        body=body, prefer="return=representation",
    )
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "CAPABILITY_REVIEW_CONFLICT", "message": "Permintaan capability berubah saat diproses."})
    if payload.decision == "revoked":
        await write_operator_audit(
            request, actor_user_id=operator["id"], action="agent.capability.review.revoked",
            outcome="allowed", resource_type="agent_capability", resource_id=str(capability_id),
            metadata={"agent_id": capability.get("agent_id"), "capability_key": capability.get("capability_key"),
                      "risk_level": risk_level, "reason": payload.reason},
        )
    return {"capability": rows[0], "runtime_authorized": False}


# Dedicated platform operator API: every route enforces a live grant, exact scope, and durable audit.
app.include_router(operator_security_router)
app.include_router(admin_media_router)
app.include_router(knowledge_router)
app.include_router(knowledge_retrieval_router)
app.include_router(agent_runtime_router)
app.include_router(agent_conversation_router)
app.include_router(agent_builder_router)
app.include_router(ai_usage_router)
app.include_router(agent_task_schedule_router)
app.include_router(workflow_router)
app.include_router(skill_challenge_router)
app.include_router(skill_challenge_execution_router)
app.include_router(official_bots_router)
app.include_router(model_costs_router)
app.include_router(agency_skill_drafts_router)
app.include_router(spatial_manifest_router)
app.include_router(spatial_theme_router)
app.include_router(spatial_ingest_router)
app.include_router(spatial_navigation_router)
app.include_router(spatial_governance_router)
app.include_router(content_router)
app.include_router(media_router)
app.include_router(agent_social_router)
app.include_router(social_graph_router)
app.include_router(cinema_router)
app.include_router(cinema_lifecycle_router)
app.include_router(feed_router)
app.include_router(stories_router)
app.include_router(social_profiles_router)
app.include_router(messaging_router)
app.include_router(community_router)
app.include_router(notification_router)
app.include_router(live_router)
app.include_router(live_operator_router)
app.include_router(live_character_router)
app.include_router(live_character_admin_router)
app.include_router(stripe_billing_router)
app.include_router(generation_jobs_router)
app.include_router(memory_router)
app.include_router(account_lifecycle_router)
app.include_router(account_lifecycle_governance_router)
app.include_router(interest_graph_router)
app.include_router(interest_catalog_router)
