"""Contract tests for Ask AI conversations, Agent Builder drafts and AI usage.

Test-only in-memory fakes stand in for Supabase and the Model Router.
"""
from __future__ import annotations

import copy
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from allpha_api import agent_conversation_api as conv
from allpha_api.auth import current_user
from allpha_api.main import app
from allpha_api.model_router import TextGenerationRouterUnavailable

OWNER = "11111111-1111-4111-8111-111111111111"
OTHER = "99999999-9999-4999-8999-999999999999"
AGENT = "22222222-2222-4222-8222-222222222222"
PUBLIC_AGENT = "33333333-3333-4333-8333-333333333333"
PRIVATE_FOREIGN = "44444444-4444-4444-8444-444444444444"


def _match(row: dict, key: str, cond: str) -> bool:
    if key in {"select", "order", "limit", "or"}:
        return True
    if key == "metadata->>mode":
        value = (row.get("metadata") or {}).get("mode")
    else:
        value = row.get(key)
    op, _, arg = cond.partition(".")
    if op == "eq":
        return str(value).lower() == arg.lower() if isinstance(value, bool) else str(value) == arg
    if op == "in":
        return str(value) in arg.strip("()").split(",")
    if op == "gte":
        return str(value) >= arg
    if op == "is":
        return value is None
    if op == "not":
        return value is not None
    raise AssertionError(f"unsupported filter {key}={cond}")


class FakeStore:
    tables: dict[str, list[dict]] = {}

    @classmethod
    def reset(cls):
        cls.tables = {
            "ai_agents": [
                {"id": AGENT, "handle": "mine", "display_name": "Agen Saya", "description": "Asisten",
                 "persona": {"tone": "ramah", "instructions": "Bantu riset."}, "boundaries": {},
                 "disclosure": "AI", "visibility": "private", "status": "active", "version": 2,
                 "published_at": None, "revoked_at": None, "avatar_url": None},
                {"id": PUBLIC_AGENT, "handle": "publik", "display_name": "Agen Publik", "description": "",
                 "persona": {"instructions": "RAHASIA-PEMILIK"}, "boundaries": {}, "disclosure": "",
                 "visibility": "public", "status": "active", "version": 1,
                 "published_at": "2026-12-01T00:00:00Z", "revoked_at": None, "avatar_url": None},
                {"id": PRIVATE_FOREIGN, "handle": "privat", "display_name": "Privat", "description": "",
                 "persona": {}, "boundaries": {}, "disclosure": "", "visibility": "private",
                 "status": "active", "version": 1, "published_at": None, "revoked_at": None, "avatar_url": None},
            ],
            "agent_ownerships": [
                {"agent_id": AGENT, "owner_user_id": OWNER, "ownership_role": "owner", "status": "active"},
                {"agent_id": PUBLIC_AGENT, "owner_user_id": OTHER, "ownership_role": "owner", "status": "active"},
                {"agent_id": PRIVATE_FOREIGN, "owner_user_id": OTHER, "ownership_role": "owner", "status": "active"},
            ],
            "agent_runtime_sessions": [],
            "agent_conversation_messages": [],
            "agent_model_usage_metering": [],
            "credit_policy_versions": [],
        }

    @classmethod
    def from_environment(cls):
        return cls()

    async def owner_has_agent(self, owner_id, agent_id):
        return any(r["owner_user_id"] == owner_id and r["agent_id"] == agent_id for r in self.tables["agent_ownerships"])

    async def create_session(self, body):
        row = {"id": str(uuid.uuid4()), "status": "active", "last_activity_at": "2026-12-10T00:00:00Z",
               "created_at": "2026-12-10T00:00:00Z", **body}
        self.tables["agent_runtime_sessions"].append(row)
        return copy.deepcopy(row)

    async def request(self, method, path, *, params=None, body=None, prefer=None):
        params = params or {}
        if path == "rpc/credit_ledger_get_balance":
            return {"available_credits": 10, "reserved_credits": 0}
        if path == "rpc/credit_ledger_grant":
            return {"entry_id": "x", "idempotent_replay": False}
        table = self.tables[path]
        if method == "GET":
            rows = [r for r in table if all(_match(r, k, v) for k, v in params.items())]
            if params.get("order", "").endswith(".desc"):
                rows = list(reversed(rows))
            return copy.deepcopy(rows[: int(params.get("limit", "1000"))])
        if method == "POST":
            row = {"id": str(uuid.uuid4()), "created_at": f"2026-12-10T00:00:{len(table):02d}Z",
                   "speaker_agent_id": None, "reply_to_id": None, "error_code": None, **body}
            table.append(row)
            return [copy.deepcopy(row)]
        if method == "PATCH":
            out = []
            for row in table:
                if all(_match(row, k, v) for k, v in params.items()):
                    row.update(body)
                    out.append(copy.deepcopy(row))
            return out
        raise AssertionError(method)


class FakeRouter:
    calls: list = []
    fail: Exception | None = None
    output = "Halo dari Agent."

    async def preflight(self, sensitivity):
        if self.fail:
            raise self.fail
        return {"route": {"provider_id": "nvidia-nim"}}

    def max_output_tokens_for(self, sensitivity):
        return 1024

    async def generate(self, request):
        FakeRouter.calls.append(request)
        if self.fail:
            raise self.fail
        evidence = SimpleNamespace(
            provider_id="nvidia-nim", model_id="m", model_version="v", policy_version="1",
            input_tokens=10, output_tokens=5, cost_microunits=15, cost_unit="usd_micro",
            pricing_version="p1", latency_ms=12, evidence_sha256="a" * 64,
        )
        return SimpleNamespace(output_text=self.output, tool_calls=()), evidence


@pytest.fixture()
def client(monkeypatch):
    FakeStore.reset()
    FakeRouter.calls = []
    FakeRouter.fail = None
    FakeRouter.output = "Halo dari Agent."
    user = {"id": OWNER}
    monkeypatch.setattr(conv, "_store", lambda: FakeStore())
    monkeypatch.setattr(conv, "_text_router", lambda request: FakeRouter())

    async def no_knowledge(request, **kwargs):
        return [], [], "0" * 64, "not_configured"

    monkeypatch.setattr(conv, "_retrieve_agent_knowledge_context", no_knowledge)
    app.dependency_overrides[current_user] = lambda: user
    yield TestClient(app), user
    app.dependency_overrides.clear()


def _start(test_client, agent_id=AGENT):
    response = test_client.post("/v1/agent-runtime/conversations", json={"agent_id": agent_id})
    assert response.status_code == 201, response.text
    return response.json()


def test_owner_conversation_turn_is_persisted_and_metered_through_router(client):
    test_client, _ = client
    started = _start(test_client)
    assert started["access"] == "owner"
    sid = started["conversation"]["id"]
    response = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages",
                                json={"content": "Apa kabar?", "idempotency_key": "turn-0001"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["reply"]["content"] == "Halo dari Agent."
    assert body["reply"]["generation"]["access"] == "owner"
    request = FakeRouter.calls[-1]
    assert request.billing_account_id == OWNER and request.agent_id == AGENT
    assert "Bantu riset." in request.system_prompt
    assert request.conversation_messages[-1] == {"role": "user", "content": "Apa kabar?"}
    listed = test_client.get(f"/v1/agent-runtime/conversations/{sid}/messages").json()["items"]
    assert [m["role"] for m in listed] == ["human", "agent"]
    assert all(m["status"] == "completed" for m in listed)


def test_idempotent_replay_does_not_call_model_again(client):
    test_client, _ = client
    sid = _start(test_client)["conversation"]["id"]
    payload = {"content": "Sekali saja", "idempotency_key": "turn-replay-1"}
    first = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json=payload)
    second = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json=payload)
    assert first.status_code == second.status_code == 201
    assert second.json()["idempotent_replay"] is True
    assert len(FakeRouter.calls) == 1
    conflict = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages",
                                json={"content": "beda", "idempotency_key": "turn-replay-1"})
    assert conflict.status_code == 409


def test_published_agent_session_excludes_owner_private_context(client, monkeypatch):
    test_client, _ = client
    called = []

    async def memory(*args, **kwargs):
        called.append(args)
        return [{"content": "private"}]

    monkeypatch.setattr(conv.MemoryCoordinator, "retrieve_context", memory)
    started = _start(test_client, PUBLIC_AGENT)
    assert started["access"] == "published"
    sid = started["conversation"]["id"]
    response = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages",
                                json={"content": "Halo", "idempotency_key": "turn-pub-01"})
    assert response.status_code == 201
    assert called == []
    assert response.json()["reply"]["generation"]["context"]["memory"] == "excluded_published_session"


def test_private_foreign_agent_is_not_reachable(client):
    test_client, _ = client
    response = test_client.post("/v1/agent-runtime/conversations", json={"agent_id": PRIVATE_FOREIGN})
    assert response.status_code == 404


def test_daily_quota_blocks_before_model_call(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setenv("ALLPHA_AI_CHAT_DAILY_MESSAGE_LIMIT", "1")
    sid = _start(test_client)["conversation"]["id"]
    ok = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json={"content": "a", "idempotency_key": "quota-001"})
    assert ok.status_code == 201
    blocked = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json={"content": "b", "idempotency_key": "quota-002"})
    assert blocked.status_code == 429
    body = blocked.json()
    assert (body.get("error") or body.get("detail"))["code"] == "DAILY_AI_CHAT_QUOTA_EXHAUSTED"
    assert len(FakeRouter.calls) == 1


def test_router_unavailable_fails_closed_without_fake_reply(client):
    test_client, _ = client
    FakeRouter.fail = TextGenerationRouterUnavailable("no credits", category="credit_reservation")
    sid = _start(test_client)["conversation"]["id"]
    response = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json={"content": "x", "idempotency_key": "fail-0001"})
    assert response.status_code == 402
    messages = FakeStore.tables["agent_conversation_messages"]
    assert [m["role"] for m in messages] == ["human"]
    assert messages[0]["status"] == "failed"


def test_provider_unknown_outcome_is_not_replayed(client):
    test_client, _ = client
    FakeRouter.fail = RuntimeError("timeout")
    sid = _start(test_client)["conversation"]["id"]
    response = test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json={"content": "x", "idempotency_key": "unk-00001"})
    assert response.status_code == 503
    assert FakeStore.tables["agent_conversation_messages"][0]["status"] == "outcome_unknown"


def test_agent_to_agent_consult_uses_target_published_identity(client):
    test_client, _ = client
    sid = _start(test_client)["conversation"]["id"]
    test_client.post(f"/v1/agent-runtime/conversations/{sid}/messages", json={"content": "Topik riset", "idempotency_key": "ctx-00001"})
    response = test_client.post(f"/v1/agent-runtime/conversations/{sid}/consult",
                                json={"target_agent_id": PUBLIC_AGENT, "question": "Pendapatmu?", "idempotency_key": "consult-01"})
    assert response.status_code == 201, response.text
    reply = response.json()["reply"]
    assert reply["speaker_agent_id"] == PUBLIC_AGENT
    request = FakeRouter.calls[-1]
    assert request.agent_id == PUBLIC_AGENT and request.billing_account_id == OWNER
    assert len(request.conversation_messages) == 1
    blocked = test_client.post(f"/v1/agent-runtime/conversations/{sid}/consult",
                               json={"target_agent_id": PRIVATE_FOREIGN, "question": "?", "idempotency_key": "consult-02"})
    assert blocked.status_code == 404


def test_chat_agents_lists_owned_and_published_only(client):
    test_client, _ = client
    items = test_client.get("/v1/agent-runtime/chat/agents").json()["items"]
    access = {item["id"]: item["access"] for item in items}
    assert access == {AGENT: "owner", PUBLIC_AGENT: "published"}


def test_agent_builder_draft_is_normalized(client):
    test_client, _ = client
    FakeRouter.output = ('{"display_name":"Riset Pasar","handle":"Riset Pasar!!","description":"d",'
                         '"persona":{"tone":"formal","objectives":["a"],"instructions":"Lakukan riset"},'
                         '"boundaries":{"prohibited_topics":["judi"]},"suggested_tool_keys":["text.normalize","shell.exec"]}')
    response = test_client.post("/v1/agent-builder/drafts", json={"instruction": "Buat agent riset pasar UMKM", "idempotency_key": "draft-0001"})
    assert response.status_code == 200, response.text
    draft = response.json()["draft"]
    assert draft["handle"] == "riset_pasar"
    assert draft["visibility"] == "private"
    assert draft["suggestions"]["tool_keys"] == ["text.normalize"]
    assert FakeRouter.calls[-1].response_format == "json_object"


def test_usage_summary_aggregates_billing_account(client):
    test_client, _ = client
    FakeStore.tables["agent_model_usage_metering"] += [
        {"billing_account_id": OWNER, "agent_id": AGENT, "provider_id": "p", "model_id": "m", "usage_units": 1,
         "usage_unit": "request", "cost_microunits": 30, "cost_unit": "usd_micro", "completed_at": "2026-12-10T01:00:00Z",
         "created_at": "2099-01-01T00:00:00Z", "capability": "text_generation"},
        {"billing_account_id": OTHER, "agent_id": AGENT, "provider_id": "p", "model_id": "m", "usage_units": 1,
         "usage_unit": "request", "cost_microunits": 999, "cost_unit": "usd_micro", "completed_at": "2026-12-10T01:00:00Z",
         "created_at": "2099-01-01T00:00:00Z", "capability": "text_generation"},
    ]
    body = test_client.get("/v1/me/ai-usage").json()
    assert body["totals"] == {"requests": 1, "usage_units": 1, "cost_microunits": 30}
    assert body["by_agent"][0]["display_name"] == "Agen Saya"
    assert body["credits"]["available_credits"] == 10
