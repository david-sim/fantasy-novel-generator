"""API-level tests for the Story Studio stage endpoints (ADR-010).

Covers GET /api/novels/{id}/stages (creation state machine + agent binding
fields) and POST /api/novels/{id}/stages/{type}/approve (409 guards,
one-step advancement, exactly-one-in_progress invariant).
"""

import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.api import stages as stages_api  # noqa: E402
from app.core.auth import get_current_user_id  # noqa: E402
from app.db.models import Artifact, ArtifactVersion, Novel, Series, WorkflowStage  # noqa: E402
from app.main import app  # noqa: E402
from app.services.workflow import STAGE_AGENT_MAP, STAGE_LABELS, STAGE_TYPES  # noqa: E402

client = TestClient(app)

OWNER = "stages-api-owner"


@pytest.fixture
def novel_id(monkeypatch):
    """A novel row against an isolated in-memory SQLite DB patched into the
    stages router, with auth resolved to OWNER.

    StaticPool + check_same_thread=False keeps the single in-memory
    connection shared across the TestClient's worker threads.
    """
    engine = create_engine(
        "sqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    # Artifact/ArtifactVersion back the ADR-012 approved_version_id resolution
    # the approve endpoint now performs.
    for table in (Series.__table__, Novel.__table__, Artifact.__table__, ArtifactVersion.__table__, WorkflowStage.__table__):
        table.create(engine)
    with Session(engine) as session:
        novel = Novel(owner_id=OWNER, title="Test Novel")
        session.add(novel)
        session.commit()
        session.refresh(novel)
        nid = novel.id
    monkeypatch.setattr(stages_api, "engine", engine)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    try:
        yield nid
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def _get_stages(nid):
    response = client.get(f"/api/novels/{nid}/stages")
    assert response.status_code == 200, response.text
    return response.json()


# ---------------------------------------------------------------------------
# GET /stages — state machine + additive binding fields
# ---------------------------------------------------------------------------


def test_get_stages_first_in_progress_rest_locked(novel_id):
    """Create -> [in_progress, locked x7] (REQ-030)."""
    stages = _get_stages(novel_id)
    assert [s["stage_type"] for s in stages] == STAGE_TYPES
    assert [s["position"] for s in stages] == list(range(8))
    assert [s["status"] for s in stages] == ["in_progress"] + ["locked"] * 7


def test_get_stages_returns_agent_binding_fields(novel_id):
    """Each stage carries agent_id / modes / default_mode / label from the map."""
    stages = _get_stages(novel_id)
    for stage in stages:
        binding = STAGE_AGENT_MAP[stage["stage_type"]]
        assert stage["agent_id"] == binding["agent_id"]
        assert stage["modes"] == binding["modes"]
        assert stage["default_mode"] == binding["default_mode"]
        assert stage["label"] == STAGE_LABELS[stage["stage_type"]]
        # Existing fields are preserved.
        assert {"stage_type", "position", "status", "approved_version_id"} <= set(stage)
    by_type = {s["stage_type"]: s for s in stages}
    assert by_type["draft"]["modes"] == ["brainstorm", "continue", "draft", "rewrite"]
    assert by_type["draft"]["default_mode"] == "continue"
    assert by_type["structural_review"]["default_mode"] == "continuity"
    assert by_type["editorial_passes"]["default_mode"] == "line_copy"
    assert by_type["final_checks"]["agent_id"] is None


def test_get_stages_idempotent(novel_id):
    first = _get_stages(novel_id)
    client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    second = _get_stages(novel_id)
    assert len(second) == len(first) == 8
    # Re-GET must not reset progress made via approve.
    assert second[0]["status"] == "approved"
    assert second[1]["status"] == "in_progress"


# ---------------------------------------------------------------------------
# POST /approve — guards and advancement
# ---------------------------------------------------------------------------


def test_approve_locked_stage_returns_409(novel_id):
    response = client.post(f"/api/novels/{novel_id}/stages/draft/approve")
    assert response.status_code == 409
    assert "locked" in response.json()["detail"]
    # State unchanged by the refused attempt.
    assert [s["status"] for s in _get_stages(novel_id)] == ["in_progress"] + ["locked"] * 7


def test_approve_already_approved_returns_409(novel_id):
    assert client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve").status_code == 200
    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 409
    assert "already approved" in response.json()["detail"]


def test_approve_advances_exactly_one_stage(novel_id):
    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 200
    assert response.json() == {"stage_type": "creative_brief", "status": "approved"}
    statuses = [s["status"] for s in _get_stages(novel_id)]
    assert statuses == ["approved", "in_progress"] + ["locked"] * 6
    assert statuses.count("in_progress") == 1


def test_approve_unknown_stage_type_returns_404(novel_id):
    response = client.post(f"/api/novels/{novel_id}/stages/not_a_stage/approve")
    assert response.status_code == 404


def test_full_pipeline_one_in_progress_at_every_step(novel_id):
    """Eight ordered approvals: exactly one in_progress until the pipeline completes."""
    for i, stage_type in enumerate(STAGE_TYPES):
        response = client.post(f"/api/novels/{novel_id}/stages/{stage_type}/approve")
        assert response.status_code == 200, (stage_type, response.text)
        statuses = [s["status"] for s in _get_stages(novel_id)]
        assert statuses[: i + 1] == ["approved"] * (i + 1)
        if i + 1 < len(STAGE_TYPES):
            assert statuses[i + 1] == "in_progress"
            assert statuses.count("in_progress") == 1
            # Stages beyond the active one are locked and cannot be approved.
            if i + 2 < len(STAGE_TYPES):
                assert (
                    client.post(
                        f"/api/novels/{novel_id}/stages/{STAGE_TYPES[i + 2]}/approve"
                    ).status_code
                    == 409
                )
        else:
            assert statuses == ["approved"] * 8
