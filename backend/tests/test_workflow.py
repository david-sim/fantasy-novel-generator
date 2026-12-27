import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.models import WorkflowStage
from app.services.workflow import approve_stage, ensure_stages, list_stages, stage_is_unlocked


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    WorkflowStage.__table__.create(engine)
    with Session(engine) as s:
        yield s


def test_ensure_stages_creates_eight(session):
    created = ensure_stages(session, 1)
    assert len(created) == 8
    assert len(list_stages(session, 1)) == 8
    assert [s.stage_type for s in list_stages(session, 1)][0] == "creative_brief"


def test_approve_unlocks_next(session):
    ensure_stages(session, 1)
    assert stage_is_unlocked(session, 1, "world_and_cast") is False
    approve_stage(session, 1, "creative_brief")
    assert stage_is_unlocked(session, 1, "creative_brief") is True
    assert stage_is_unlocked(session, 1, "world_and_cast") is True
    assert stage_is_unlocked(session, 1, "story_design") is False


def test_approve_unknown_stage_raises(session):
    ensure_stages(session, 1)
    with pytest.raises(ValueError):
        approve_stage(session, 1, "nope")


def test_ensure_stages_idempotent(session):
    ensure_stages(session, 1)
    ensure_stages(session, 1)
    assert len(list_stages(session, 1)) == 8
