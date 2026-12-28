"""API-level tests for the Story Studio stage endpoints (ADR-010 + ADR-016).

Covers GET /api/novels/{id}/stages (creation state machine + agent binding
fields + approve-gate visibility fields) and
POST /api/novels/{id}/stages/{type}/approve (409 guards, expected-artifact
gating, one-step advancement, exactly-one-in_progress invariant).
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
from app.db.models import (  # noqa: E402
    Artifact,
    ArtifactVersion,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    Series,
    WorkflowStage,
)
from app.main import app  # noqa: E402
from app.services.workflow import STAGE_AGENT_MAP, STAGE_LABELS, STAGE_TYPES  # noqa: E402

client = TestClient(app)

OWNER = "stages-api-owner"


@pytest.fixture
def stages_engine(monkeypatch):
    """Isolated in-memory SQLite patched into the stages router.

    StaticPool + check_same_thread=False keeps the single in-memory
    connection shared across the TestClient's worker threads. Includes the
    stage_ready tables (chapter/character/creature/canon_record).
    """
    engine = create_engine(
        "sqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    # Artifact/ArtifactVersion back the ADR-012 approved_version_id resolution
    # and the ADR-016 stage_ready gate the approve endpoint performs.
    for table in (
        Series.__table__,
        Novel.__table__,
        Chapter.__table__,
        Character.__table__,
        Creature.__table__,
        CanonRecord.__table__,
        Artifact.__table__,
        ArtifactVersion.__table__,
        WorkflowStage.__table__,
    ):
        table.create(engine)
    monkeypatch.setattr(stages_api, "engine", engine)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    try:
        yield engine
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


@pytest.fixture
def novel_id(stages_engine):
    with Session(stages_engine) as session:
        novel = Novel(owner_id=OWNER, title="Test Novel")
        session.add(novel)
        session.commit()
        session.refresh(novel)
        yield novel.id


# ---------------------------------------------------------------------------
# Seeding helpers: produce each stage's expected artifact (ARCH §4.7.3)
# ---------------------------------------------------------------------------


def accept_artifact(session, novel_id, kind, content, source_context=None):
    """Simulate an Accept: artifact container + a provisional content version."""
    artifact = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind)
    session.add(artifact)
    session.commit()
    version = ArtifactVersion(
        artifact_id=artifact.id,
        version_number=1,
        content=content,
        origin="agent",
        approval_status="provisional",
        source_context=source_context,
    )
    session.add(version)
    artifact.current_version_number = 1
    session.commit()
    session.refresh(version)
    return version


def seed_stage_artifact(engine, novel_id, stage_type):
    """Create whatever ``stage_ready`` needs for ``stage_type`` to pass."""
    with Session(engine) as session:
        if stage_type == "creative_brief":
            accept_artifact(session, novel_id, "brief", "The accepted brief")
        elif stage_type == "world_and_cast":
            session.add(Character(novel_id=novel_id, name="Kael"))
            session.commit()
        elif stage_type == "story_design":
            if not session.query(Chapter).filter_by(novel_id=novel_id).count():
                session.add(Chapter(novel_id=novel_id, chapter_number=1, title="One"))
                session.commit()
        elif stage_type == "draft":
            chapter = session.query(Chapter).filter_by(novel_id=novel_id).first()
            if chapter is None:
                session.add(Chapter(novel_id=novel_id, chapter_number=1, title="One", content="Drafted prose."))
            else:
                chapter.content = "Drafted prose."
            session.commit()
        elif stage_type in ("structural_review", "editorial_passes"):
            accept_artifact(
                session, novel_id, "review", f"{stage_type} findings",
                source_context={"run_id": f"run-{stage_type}", "stage_type": stage_type},
            )
        elif stage_type == "publication_preparation":
            accept_artifact(session, novel_id, "checklist", "The checklist")
        elif stage_type == "final_checks":
            accept_artifact(session, novel_id, "final_review", "Reviewed by the author")


# ---------------------------------------------------------------------------
# GET /stages — state machine + additive binding fields
# ---------------------------------------------------------------------------


def _get_stages(nid):
    response = client.get(f"/api/novels/{nid}/stages")
    assert response.status_code == 200, response.text
    return response.json()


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


def test_get_stages_idempotent(novel_id, stages_engine):
    first = _get_stages(novel_id)
    seed_stage_artifact(stages_engine, novel_id, "creative_brief")
    client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    second = _get_stages(novel_id)
    assert len(second) == len(first) == 8
    # Re-GET must not reset progress made via approve.
    assert second[0]["status"] == "approved"
    assert second[1]["status"] == "in_progress"


# ---------------------------------------------------------------------------
# POST /approve — guards, approve gating and advancement
# ---------------------------------------------------------------------------


def test_approve_locked_stage_returns_409(novel_id):
    """The locked guard precedes the artifact gate: named locked message."""
    response = client.post(f"/api/novels/{novel_id}/stages/draft/approve")
    assert response.status_code == 409
    assert "locked" in response.json()["detail"]
    # State unchanged by the refused attempt.
    assert [s["status"] for s in _get_stages(novel_id)] == ["in_progress"] + ["locked"] * 7


def test_approve_already_approved_returns_409(novel_id, stages_engine):
    seed_stage_artifact(stages_engine, novel_id, "creative_brief")
    assert client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve").status_code == 200
    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 409
    assert "already approved" in response.json()["detail"]


def test_approve_advances_exactly_one_stage(novel_id, stages_engine):
    seed_stage_artifact(stages_engine, novel_id, "creative_brief")
    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 200
    assert response.json() == {"stage_type": "creative_brief", "status": "approved"}
    statuses = [s["status"] for s in _get_stages(novel_id)]
    assert statuses == ["approved", "in_progress"] + ["locked"] * 6
    assert statuses.count("in_progress") == 1


def test_approve_unknown_stage_type_returns_404(novel_id):
    response = client.post(f"/api/novels/{novel_id}/stages/not_a_stage/approve")
    assert response.status_code == 404


def test_full_pipeline_one_in_progress_at_every_step(novel_id, stages_engine):
    """Eight ordered approvals (each gate seeded): one in_progress throughout."""
    for i, stage_type in enumerate(STAGE_TYPES):
        # Without the expected artifact the gate refuses with the named 409
        # (ADR-016), leaving the state machine untouched.
        refused = client.post(f"/api/novels/{novel_id}/stages/{stage_type}/approve")
        assert refused.status_code == 409, (stage_type, refused.text)
        assert refused.json()["code"] == "expected_artifact_missing"
        seed_stage_artifact(stages_engine, novel_id, stage_type)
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
