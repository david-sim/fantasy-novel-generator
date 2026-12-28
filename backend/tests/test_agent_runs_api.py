import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.api import agent_runs as agent_runs_api  # noqa: E402
from app.core.auth import get_current_user_id  # noqa: E402
from app.db.models import AgentRun, Novel  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)

OWNER = "agent-runs-owner"
RUN_ID = "22222222-2222-2222-2222-222222222222"


def test_create_agent_run_requires_auth():
    assert client.post("/api/novels/1/agent-runs", json={"agent_id": "drafting_partner"}).status_code == 401


def test_get_agent_run_requires_auth():
    assert client.get("/api/agent-runs/some-run-id").status_code == 401


@pytest.fixture
def store(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    for table in (Novel.__table__, AgentRun.__table__):
        table.create(engine)
    monkeypatch.setattr(agent_runs_api, "engine", engine)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    yield engine
    app.dependency_overrides.pop(get_current_user_id, None)


@pytest.fixture
def run_row(store):
    with Session(store) as session:
        novel = Novel(owner_id=OWNER, title="Run Novel")
        session.add(novel)
        session.commit()
        novel_id = novel.id
    manifest = {
        "version": "1",
        "agent_id": "drafting_partner",
        "mode": "draft",
        "chapter_id": 7,
        "artifacts": [{"kind": "brief", "version_number": 2, "origin": "agent", "approval_status": "approved"}],
        "tokens": {"digest": 120, "retrieved": 900, "chapter": 800, "total": 1820, "headroom": 14180},
        "included": [{"name": "Ice Debt", "type": "magic_rule", "status": "approved"}],
        "truncated": [{"name": "Chapter 3", "section": "chapter", "from_tokens": 9000, "to_tokens": 8000, "reason": "chapter cap 8000 tokens"}],
        "excluded": [{"name": "Beacon 12", "type": "place", "reason": "digest+retrieved budget 8000 tokens"}],
        "total_tokens": 1820,
        "cap_tokens": 16000,
        "degraded": True,
        "exclusion_note": "1 canon record excluded and Chapter 3 truncated to fit the context budget (16,000 tokens).",
        "raw_qa_tokens": 0,
    }
    with Session(store) as session:
        session.add(
            AgentRun(
                id=RUN_ID,
                owner_id=OWNER,
                novel_id=novel_id,
                agent_id="drafting_partner",
                mode="draft",
                status="succeeded",
                result={"options": [{"text": "prose"}]},
                input_manifest=manifest,
            )
        )
        session.commit()
    return novel_id, manifest


def test_get_agent_run_returns_the_input_manifest(store, run_row):
    """§4.8.2: the panel reads the assembled context manifest off the run."""
    novel_id, manifest = run_row
    response = client.get(f"/api/agent-runs/{RUN_ID}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["run_id"] == RUN_ID
    assert body["status"] == "succeeded"
    assert body["result"] == {"options": [{"text": "prose"}]}
    assert body["input_manifest"] == manifest
    assert body["input_manifest"]["exclusion_note"]
    assert body["input_manifest"]["raw_qa_tokens"] == 0


def test_get_agent_run_manifest_is_null_before_a_worker_run(store, run_row):
    novel_id, _ = run_row
    with Session(store) as session:
        session.add(
            AgentRun(id="33333333-3333-3333-3333-333333333333", owner_id=OWNER, novel_id=novel_id, agent_id="brief_coach", status="queued")
        )
        session.commit()
    body = client.get("/api/agent-runs/33333333-3333-3333-3333-333333333333").json()
    assert body["status"] == "queued"
    assert body["input_manifest"] is None


def test_get_agent_run_still_enforces_ownership(store, run_row):
    app.dependency_overrides[get_current_user_id] = lambda: "intruder"
    assert client.get(f"/api/agent-runs/{RUN_ID}").status_code == 403
