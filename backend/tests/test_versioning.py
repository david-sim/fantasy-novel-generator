import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db.models import Artifact, ArtifactVersion, WorkflowStage
from app.services.versioning import snapshot, current_version, list_versions, restore_version, mark_needs_review


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    Artifact.__table__.create(engine)
    ArtifactVersion.__table__.create(engine)
    WorkflowStage.__table__.create(engine)
    with Session(engine) as s:
        yield s


def _artifact(session):
    a = Artifact(owner_id="u1", novel_id=1, kind="chapter")
    session.add(a)
    session.commit()
    session.refresh(a)
    return a


def test_snapshot_creates_version_one(session):
    a = _artifact(session)
    v = snapshot(session, a.id, "draft one", origin="agent")
    assert v.version_number == 1
    assert a.current_version_number == 1


def test_snapshots_increment_and_current_resolves(session):
    a = _artifact(session)
    snapshot(session, a.id, "v1", origin="writer")
    snapshot(session, a.id, "v2", origin="writer")
    assert current_version(session, a.id).content == "v2"
    assert [v.version_number for v in list_versions(session, a.id)] == [1, 2]


def test_restore_creates_new_version(session):
    a = _artifact(session)
    snapshot(session, a.id, "original", origin="writer")
    snapshot(session, a.id, "changed", origin="writer")
    restored = restore_version(session, a.id, 1)
    assert restored.version_number == 3
    assert restored.content == "original"
    assert current_version(session, a.id).content == "original"
    assert [v.version_number for v in list_versions(session, a.id)] == [1, 2, 3]


def test_mark_needs_review(session):
    for i, st in enumerate(["creative_brief", "world_and_cast", "story_design"]):
        session.add(WorkflowStage(novel_id=1, stage_type=st, position=i, status="approved"))
    session.commit()
    changed = mark_needs_review(session, 1, "creative_brief")
    assert changed == 2
    rows = {s.stage_type: s.status for s in session.scalars(select(WorkflowStage)).all()}
    assert rows["creative_brief"] == "approved"
    assert rows["world_and_cast"] == "needs_review"
    assert rows["story_design"] == "needs_review"
