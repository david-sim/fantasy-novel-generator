"""Propose-first instruction tests (ADR-013, docs/ARCHITECTURE.md §4.7.2).

The GET /propose-instruction helper is a pure read: it names novel fields +
approved upstream artifacts (+ the selected chapter slot at draft/review
stages) and enqueues nothing. Submission stays the explicit POST /agent-runs.
"""

import json
import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, func, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.api import propose as propose_api  # noqa: E402
from app.core.auth import get_current_user_id  # noqa: E402
from app.db.models import (  # noqa: E402
    AgentRun,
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
from app.services.propose import build_propose_instruction  # noqa: E402

client = TestClient(app)

OWNER = "propose-owner"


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
        AgentRun.__table__,
    ):
        table.create(engine)
    return engine


@pytest.fixture
def novel(engine_, monkeypatch):
    monkeypatch.setattr(propose_api, "engine", engine_)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    with Session(engine_) as session:
        row = Novel(
            owner_id=OWNER,
            title="Ashes of the Ember Court",
            genre="epic fantasy",
            tone="grim but hopeful",
            themes="redemption, inherited guilt",
            synopsis="A disgraced mage must repay a debt to the court that exiled her.",
        )
        session.add(row)
        session.commit()
        session.refresh(row)
        nid = row.id
    try:
        yield nid
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def _get(novel_id, stage_type, **params):
    response = client.get(
        f"/api/novels/{novel_id}/propose-instruction", params={"stage_type": stage_type, **params}
    )
    return response


def _accept(session, novel_id, kind, content):
    artifact = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind)
    session.add(artifact)
    session.commit()
    session.add(
        ArtifactVersion(artifact_id=artifact.id, version_number=1, content=content, origin="agent", approval_status="provisional")
    )
    artifact.current_version_number = 1
    session.commit()


# ---------------------------------------------------------------------------
# Content of the instruction
# ---------------------------------------------------------------------------


def test_instruction_names_novel_fields(novel, engine_):
    response = _get(novel, "creative_brief")
    assert response.status_code == 200, response.text
    instruction = response.json()["instruction"]
    assert instruction
    assert "Ashes of the Ember Court" in instruction
    assert "epic fantasy" in instruction
    assert "grim but hopeful" in instruction
    assert "redemption, inherited guilt" in instruction
    assert "disgraced mage" in instruction


def test_omits_absent_novel_fields(engine_, monkeypatch):
    monkeypatch.setattr(propose_api, "engine", engine_)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    with Session(engine_) as session:
        row = Novel(owner_id=OWNER, title="Bare")
        session.add(row)
        session.commit()
        nid = row.id
    instruction = _get(nid, "creative_brief").json()["instruction"]
    assert "Genre:" not in instruction
    assert "Synopsis:" not in instruction
    app.dependency_overrides.pop(get_current_user_id, None)


def test_long_synopsis_truncated(engine_, monkeypatch):
    monkeypatch.setattr(propose_api, "engine", engine_)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    with Session(engine_) as session:
        row = Novel(owner_id=OWNER, title="Long", synopsis="lorem ipsum " * 300)
        session.add(row)
        session.commit()
        nid = row.id
    instruction = _get(nid, "creative_brief").json()["instruction"]
    assert "…" in instruction
    assert len(instruction) < 1200
    app.dependency_overrides.pop(get_current_user_id, None)


def test_manifest_names_approved_artifacts_with_counts_and_titles(novel, engine_, monkeypatch):
    """Approved brief/canon/plan are named (count + names), never inlined.

    Uses the real Accept path so the canon/plan documents also materialize
    their typed rows (ADR-014/015) exactly as the Studio does.
    """
    from app.api import artifacts as artifacts_api

    monkeypatch.setattr(artifacts_api, "engine", engine_)
    doc = {
        "records": [
            {"type": "character", "name": "Kael", "content": "disgraced mage"},
            {"type": "creature", "name": "Drake", "content": "fire lizard"},
            {"type": "place", "name": "Ember Court", "content": "seat in exile"},
        ]
    }
    plan = {
        "outline": [
            {"chapter_number": 1, "title": "The Crossing"},
            {"chapter_number": 2, "title": "Ashes"},
        ]
    }
    brief_id = client.post(f"/api/novels/{novel}/artifacts", json={"kind": "brief"}).json()["id"]
    client.post(f"/api/artifacts/{brief_id}/versions", json={"content": "BRIEF BODY SHOULD NOT APPEAR IN THE PROMPT", "origin": "agent"})
    canon_id = client.post(f"/api/novels/{novel}/artifacts", json={"kind": "canon"}).json()["id"]
    client.post(f"/api/artifacts/{canon_id}/versions", json={"content": json.dumps(doc), "origin": "agent"})
    plan_id = client.post(f"/api/novels/{novel}/artifacts", json={"kind": "plan"}).json()["id"]
    client.post(f"/api/artifacts/{plan_id}/versions", json={"content": json.dumps(plan), "origin": "agent"})

    instruction = _get(novel, "story_design").json()["instruction"]
    assert "brief ✓" in instruction
    assert "canon ✓" in instruction
    assert "3 records" in instruction  # character + creature + canon record
    assert "Kael" in instruction and "Ember Court" in instruction
    assert "plan ✓" in instruction
    assert "2 chapter slots" in instruction
    assert "The Crossing" in instruction
    # Naming, not inlining (NFR-006/007): artifact bodies never appear.
    assert "BRIEF BODY" not in instruction


def test_selected_chapter_slot_named_for_draft_and_review(novel, engine_):
    with Session(engine_) as session:
        session.add(
            Chapter(
                novel_id=novel,
                chapter_number=2,
                title="Ashes",
                pov="Kael (first person)",
                tense="past",
                word_count_target=2500,
                goal="Reach the court",
                obstacle="The border warden",
                outcome="Crosses at a cost",
                content="Existing prose here.",
            )
        )
        session.commit()
        chapter_id = session.scalar(select(Chapter.id).where(Chapter.novel_id == novel))
    draft = _get(novel, "draft", mode="draft", chapter_id=chapter_id).json()["instruction"]
    assert "Chapter 2: Ashes" in draft
    assert "Kael (first person)" in draft
    assert "tense past" in draft
    assert "2500" in draft
    assert "Reach the court" in draft
    assert "manuscript content is attached" in draft
    review = _get(novel, "structural_review", mode="continuity", chapter_id=chapter_id).json()["instruction"]
    assert "Chapter 2: Ashes" in review
    assert "Continuity-review" in review


def test_chapter_only_for_draft_review_stages(novel, engine_):
    with Session(engine_) as session:
        session.add(Chapter(novel_id=novel, chapter_number=1, title="One"))
        session.commit()
        chapter_id = session.scalar(select(Chapter.id).where(Chapter.novel_id == novel))
    instruction = _get(novel, "story_design", chapter_id=chapter_id).json()["instruction"]
    assert "Selected chapter" not in instruction


# ---------------------------------------------------------------------------
# No-auto-run + scoping (REQ-030/031/039, NFR-001)
# ---------------------------------------------------------------------------


def test_pure_read_no_enqueue_no_writes(novel, engine_, monkeypatch):
    def tripwire(*args, **kwargs):
        raise AssertionError("propose-instruction must never touch the queue")

    monkeypatch.setattr("app.core.queue.get_queue", tripwire)
    with Session(engine_) as session:
        session.add(Chapter(novel_id=novel, chapter_number=1, title="One", content="Prose."))
        session.commit()
        chapter_id = session.scalar(select(Chapter.id).where(Chapter.novel_id == novel))
        counts = lambda: (
            session.scalar(select(func.count()).select_from(AgentRun.__table__)),
            session.scalar(select(func.count()).select_from(ArtifactVersion.__table__)),
            session.scalar(select(func.count()).select_from(WorkflowStage.__table__)),
        )
        before = counts()
    response = _get(novel, "draft", mode="continue", chapter_id=chapter_id)
    assert response.status_code == 200
    assert "Chapter 1" in response.json()["instruction"]
    with Session(engine_) as session:
        assert counts() == before
        assert session.scalar(select(func.count()).select_from(AgentRun.__table__)) == 0
    # A foreign chapter_id is refused before any state work.
    assert _get(novel, "draft", chapter_id=999).status_code == 404


def test_final_checks_has_no_propose(novel):
    response = _get(novel, "final_checks")
    assert response.status_code == 400
    assert "no agent" in response.json()["detail"]


def test_unknown_stage_404_and_bad_mode_400(novel):
    assert _get(novel, "not_a_stage").status_code == 404
    bad = _get(novel, "draft", mode="telepathy")
    assert bad.status_code == 400
    assert "telepathy" in bad.json()["detail"]


def test_owner_scoped(novel):
    app.dependency_overrides[get_current_user_id] = lambda: "someone-else"
    try:
        assert _get(novel, "creative_brief").status_code == 403
    finally:
        app.dependency_overrides[get_current_user_id] = lambda: OWNER


def test_service_raises_for_unknown_stage(novel, engine_):
    with Session(engine_) as session:
        with pytest.raises(ValueError, match="Unknown stage"):
            build_propose_instruction(novel, "not_a_stage", session=session)
        text = build_propose_instruction(novel, "draft", mode="draft", session=session)
        assert "Draft" in text or "draft" in text
