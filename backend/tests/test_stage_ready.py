"""stage_ready gating tests (ADR-016, docs/ARCHITECTURE.md §4.7.3).

Service-level predicate matrix (all 8 stages: not-ready copy first, ready
after the expected artifact exists, review provenance scoping in both
directions) + endpoint-level approve 409 body and GET /stages
approve_ready/approve_blocker visibility.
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
    WorkflowStage,
)
from app.main import app  # noqa: E402
from app.services.stages_readiness import (  # noqa: E402
    MISSING_MESSAGES,
    stage_ready,
)
from app.services.workflow import STAGE_TYPES  # noqa: E402

client = TestClient(app)

OWNER = "stage-ready-owner"

EXPECTED_KINDS = {
    "creative_brief": "brief",
    "world_and_cast": "canon",
    "story_design": "plan",
    "draft": "manuscript",
    "structural_review": "review",
    "editorial_passes": "review",
    "publication_preparation": "checklist",
    "final_checks": "final_review",
}


@pytest.fixture
def engine_():
    engine = create_engine(
        "sqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    for table in (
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
    return engine


@pytest.fixture
def studio(engine_, monkeypatch):
    """Novel + all 8 stage rows with the routers/services patched in."""
    monkeypatch.setattr(stages_api, "engine", engine_)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    with Session(engine_) as session:
        novel = Novel(owner_id=OWNER, title="Gate Novel")
        session.add(novel)
        session.commit()
        session.refresh(novel)
        for i, stage_type in enumerate(STAGE_TYPES):
            session.add(
                WorkflowStage(
                    novel_id=novel.id,
                    stage_type=stage_type,
                    position=i,
                    status="locked" if i else "in_progress",
                )
            )
        session.commit()
        nid = novel.id
    try:
        yield nid
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def _accept(session, novel_id, kind, content, source_context=None):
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
    return version


SEEDERS = {
    "creative_brief": lambda s, nid: _accept(s, nid, "brief", "A brief"),
    "world_and_cast": lambda s, nid: (s.add(CanonRecord(novel_id=nid, owner_id=OWNER, record_type="place", name="Vale")), s.commit()),
    "story_design": lambda s, nid: (s.add(Chapter(novel_id=nid, chapter_number=1)), s.commit()),
    "draft": lambda s, nid: (s.add(Chapter(novel_id=nid, chapter_number=1, content="Prose.")), s.commit()),
    "structural_review": lambda s, nid: _accept(s, nid, "review", "Structural findings", {"run_id": "r1", "stage_type": "structural_review"}),
    "editorial_passes": lambda s, nid: _accept(s, nid, "review", "Line findings", {"run_id": "r2", "stage_type": "editorial_passes"}),
    "publication_preparation": lambda s, nid: _accept(s, nid, "checklist", "Checklist"),
    "final_checks": lambda s, nid: _accept(s, nid, "final_review", "Reviewed"),
}


# ---------------------------------------------------------------------------
# Service predicate
# ---------------------------------------------------------------------------


def test_stage_ready_all_false_with_copy_and_kind(studio, engine_):
    with Session(engine_) as session:
        for stage_type in STAGE_TYPES:
            result = stage_ready(session, studio, stage_type)
            assert result == {
                "ready": False,
                "artifact_kind": EXPECTED_KINDS[stage_type],
                "missing": MISSING_MESSAGES[stage_type],
            }


@pytest.mark.parametrize("stage_type", STAGE_TYPES)
def test_stage_ready_true_after_expected_artifact(studio, engine_, stage_type):
    with Session(engine_) as session:
        assert stage_ready(session, studio, stage_type)["ready"] is False
        SEEDERS[stage_type](session, studio)
        result = stage_ready(session, studio, stage_type)
        assert result["ready"] is True, result
        assert result["missing"] is None


def test_stage_ready_world_cast_counts_all_typed_stores(studio, engine_):
    with Session(engine_) as session:
        session.add(Character(novel_id=studio, name="Kael"))
        session.add(Creature(novel_id=studio, name="Drake"))
        session.add(CanonRecord(novel_id=studio, owner_id=OWNER, record_type="faction", name="Ember Court"))
        session.commit()
        assert stage_ready(session, studio, "world_and_cast")["ready"] is True


def test_stage_ready_draft_requires_real_content(studio, engine_):
    """Whitespace-only content does not count (Assumption A1: empty slots tolerated elsewhere)."""
    with Session(engine_) as session:
        session.add(Chapter(novel_id=studio, chapter_number=1, content="   \n "))
        session.commit()
        assert stage_ready(session, studio, "draft")["ready"] is False
        session.add(Chapter(novel_id=studio, chapter_number=2, title="Two"))
        session.commit()
        # Slots alone satisfy story_design, never draft.
        assert stage_ready(session, studio, "story_design")["ready"] is True
        assert stage_ready(session, studio, "draft")["ready"] is False


def test_stage_ready_review_pair_is_scoped_both_directions(studio, engine_):
    """A structural-tagged Accept never satisfies editorial_passes (and vice versa)."""
    with Session(engine_) as session:
        _accept(session, studio, "review", "Structural findings", {"run_id": "r1", "stage_type": "structural_review"})
        assert stage_ready(session, studio, "structural_review")["ready"] is True
        assert stage_ready(session, studio, "editorial_passes")["ready"] is False
        _accept(session, studio, "review", "Line findings", {"run_id": "r2", "stage_type": "editorial_passes"})
        assert stage_ready(session, studio, "editorial_passes")["ready"] is True


def test_stage_ready_ignores_untagged_legacy_review(studio, engine_):
    """Untagged (pre-ADR-016) review versions gate as missing — no bypass."""
    with Session(engine_) as session:
        _accept(session, studio, "review", "Untagged findings", {"run_id": "r1"})
        assert stage_ready(session, studio, "structural_review")["ready"] is False
        assert stage_ready(session, studio, "editorial_passes")["ready"] is False


def test_stage_ready_unknown_stage(studio, engine_):
    with Session(engine_) as session:
        result = stage_ready(session, studio, "not_a_stage")
        assert result["ready"] is False
        assert result["artifact_kind"] is None
        assert "not_a_stage" in result["missing"]


def test_stage_ready_is_pure_read(studio, engine_):
    from sqlalchemy import func, select

    with Session(engine_) as session:
        before = {
            kind: session.scalar(select(func.count()).select_from(table))
            for kind, table in (
                ("artifact", Artifact.__table__),
                ("version", ArtifactVersion.__table__),
                ("chapter", Chapter.__table__),
            )
        }
        for stage_type in STAGE_TYPES:
            stage_ready(session, studio, stage_type)
        after = {
            kind: session.scalar(select(func.count()).select_from(table))
            for kind, table in (
                ("artifact", Artifact.__table__),
                ("version", ArtifactVersion.__table__),
                ("chapter", Chapter.__table__),
            )
        }
        assert before == after


# ---------------------------------------------------------------------------
# Endpoint wiring
# ---------------------------------------------------------------------------


def test_approve_409_names_missing_artifact(studio):
    response = client.post(f"/api/novels/{studio}/stages/story_design/approve")
    # story_design is locked (predecessor unapproved) -> the unchanged locked
    # guard wins over the artifact gate (§4.7.3 endpoint order).
    assert response.status_code == 409
    assert "locked" in response.json()["detail"]


def test_approve_gate_returns_named_copy_and_machine_code(studio):
    """First unlocked stage with nothing accepted -> 409 + code/artifact_kind."""
    response = client.post(f"/api/novels/{studio}/stages/creative_brief/approve")
    assert response.status_code == 409
    body = response.json()
    assert body["detail"] == MISSING_MESSAGES["creative_brief"]
    assert body["code"] == "expected_artifact_missing"
    assert body["artifact_kind"] == "brief"


def test_get_stages_reports_approve_gate_fields(studio, engine_):
    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{studio}/stages").json()}
    first = stages["creative_brief"]
    assert first["approve_ready"] is False
    assert first["approve_blocker"] == MISSING_MESSAGES["creative_brief"]
    assert first["artifact_kind"] == "brief"
    # The final_checks gate uses the author-recorded final_review copy.
    assert stages["final_checks"]["approve_blocker"] == MISSING_MESSAGES["final_checks"]

    with Session(engine_) as session:
        _accept(session, studio, "brief", "A brief")
    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{studio}/stages").json()}
    assert stages["creative_brief"]["approve_ready"] is True
    assert stages["creative_brief"]["approve_blocker"] is None
