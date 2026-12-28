"""Chapter slots (ADR-014) + typed canon records (ADR-015).

Covers: plan Accept materializes ordered ``Chapter`` slot rows idempotently
(preserving drafted content); ``PATCH /novels/{id}/chapters/{id}`` persists
per-chapter content/slot edits (fixing the local-only insert); chapter CRUD
and derived status; canon Accept materializes character/creature/other typed
rows; owner-scoped CRUD for characters/creatures/canon records; and the
``NovelDetail.canon_records`` feed.
"""

import json
import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.api import artifacts as artifacts_api  # noqa: E402
from app.api import novels as novels_api  # noqa: E402
from app.api import stages as stages_api  # noqa: E402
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

client = TestClient(app)

OWNER = "chapters-canon-owner"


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
    for module in (novels_api, artifacts_api, stages_api):
        monkeypatch.setattr(module, "engine", engine_)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    with Session(engine_) as session:
        row = Novel(owner_id=OWNER, title="Grid Novel")
        session.add(row)
        session.commit()
        session.refresh(row)
        nid = row.id
    try:
        yield nid
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def _artifact(session, novel_id, kind):
    a = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind)
    session.add(a)
    session.commit()
    session.refresh(a)
    return a


def _post_version(artifact_id, content, **kw):
    body = {"content": content if isinstance(content, str) else json.dumps(content), "origin": "agent", "approval_status": "provisional", **kw}
    return client.post(f"/api/artifacts/{artifact_id}/versions", json=body)


# ---------------------------------------------------------------------------
# Plan Accept -> Chapter slot rows (ADR-014)
# ---------------------------------------------------------------------------

PLAN_DOC = {
    "outline": [
        {"chapter_number": 1, "title": "The Crossing", "pov": "Kael", "tense": "past", "word_count_target": 2200, "goal": "Leave home", "obstacle": "Border wardens", "outcome": "Escape"},
        {"chapter_number": 2, "title": "Ashes", "pov": "Mira", "tense": "past", "word_count_target": 1800},
    ]
}


def test_plan_accept_materializes_slots(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "plan").id
    response = _post_version(artifact_id, PLAN_DOC)
    assert response.status_code == 201, response.text
    assert response.json()["materialized"]["chapter_slots"] == 2
    with Session(engine_) as session:
        chapters = session.scalars(select(Chapter).where(Chapter.novel_id == novel).order_by(Chapter.chapter_number)).all()
        assert [c.chapter_number for c in chapters] == [1, 2]
        assert chapters[0].title == "The Crossing"
        assert chapters[0].pov == "Kael"
        assert chapters[0].word_count_target == 2200
        assert chapters[0].goal == "Leave home"
        assert chapters[1].outcome is None


def test_plan_reaccept_preserves_drafted_content(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "plan").id
    _post_version(artifact_id, PLAN_DOC)
    with Session(engine_) as session:
        first = session.scalar(select(Chapter).where(Chapter.novel_id == novel, Chapter.chapter_number == 1))
        first.content = "My drafted prose that must survive."
        session.commit()
        first_id = first.id
    # Accept a revised plan for the same chapter number.
    revised = {"outline": [{"chapter_number": 1, "title": "Renamed", "pov": "Mira"}]}
    _post_version(artifact_id, revised)
    with Session(engine_) as session:
        chapter = session.get(Chapter, first_id)
        assert chapter.content == "My drafted prose that must survive."
        assert chapter.title == "Renamed"  # slot column updated
        assert chapter.pov == "Mira"
        assert session.scalar(select(Chapter.novel_id).where(Chapter.novel_id == novel)) is not None
        # Still exactly one row for chapter 1 (idempotent upsert, not appended).
        count = len(session.scalars(select(Chapter).where(Chapter.novel_id == novel, Chapter.chapter_number == 1)).all())
        assert count == 1


def test_chapter_slots_listed_and_status(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "plan").id
    _post_version(artifact_id, PLAN_DOC)
    listed = client.get(f"/api/novels/{novel}/chapters")
    assert listed.status_code == 200, listed.text
    rows = listed.json()
    assert [r["chapter_number"] for r in rows] == [1, 2]
    # No content and story-design approval pending -> "planned".
    assert rows[0]["status"] == "planned"
    assert rows[0]["pov"] == "Kael"


def test_plan_without_outline_materializes_nothing(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "plan").id
    response = _post_version(artifact_id, {"book_question": "why?"})
    assert response.status_code == 201
    assert "materialized" not in response.json()


# ---------------------------------------------------------------------------
# PATCH persists per-chapter content/edits (fixes local-only insert)
# ---------------------------------------------------------------------------


def test_patch_chapter_persists_content(novel, engine_):
    with Session(engine_) as session:
        chapter = Chapter(novel_id=novel, chapter_number=1, title="One")
        session.add(chapter)
        session.commit()
        chapter_id = chapter.id
    response = client.patch(
        f"/api/novels/{novel}/chapters/{chapter_id}",
        json={"content": "Inserted prose.", "word_count_target": 1500},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["content"] == "Inserted prose."
    assert body["word_count_target"] == 1500
    assert body["status"] == "drafted"
    # Survives reload (a fresh read of the same DB).
    again = client.get(f"/api/novels/{novel}/chapters").json()
    assert again[0]["content"] == "Inserted prose."
    assert again[0]["status"] == "drafted"


def test_patch_chapter_owner_scoped(novel, engine_):
    with Session(engine_) as session:
        chapter = Chapter(novel_id=novel, chapter_number=1, title="One")
        session.add(chapter)
        session.commit()
        chapter_id = chapter.id
    app.dependency_overrides[get_current_user_id] = lambda: "intruder"
    try:
        assert client.patch(f"/api/novels/{novel}/chapters/{chapter_id}", json={"content": "x"}).status_code == 403
    finally:
        app.dependency_overrides[get_current_user_id] = lambda: OWNER


def test_chapter_crud_manual(novel, engine_):
    created = client.post(f"/api/novels/{novel}/chapters", json={"chapter_number": 3, "title": "Manual"})
    assert created.status_code == 201, created.text
    cid = created.json()["id"]
    assert client.post(f"/api/novels/{novel}/chapters", json={"chapter_number": 3, "title": "Dup"}).status_code == 409
    deleted = client.delete(f"/api/novels/{novel}/chapters/{cid}")
    assert deleted.status_code == 204
    assert client.patch(f"/api/novels/{novel}/chapters/{cid}", json={"content": "gone"}).status_code == 404


# ---------------------------------------------------------------------------
# Canon Accept -> typed records (ADR-015)
# ---------------------------------------------------------------------------

CANON_DOC = {
    "records": [
        {"type": "character", "name": "Kael", "role": "protagonist", "content": "A disgraced mage.", "suggested_status": "provisional"},
        {"type": "creature", "name": "Drake", "species_type": "fire lizard", "content": "Ancient and territorial."},
        {"type": "place", "name": "Ember Court", "content": "Seat of the exiled court.", "suggested_status": "proposed"},
        {"type": "faction", "name": "Wardens", "content": "Border guard order."},
    ]
}


def test_canon_accept_materializes_typed_records(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "canon").id
    response = _post_version(artifact_id, CANON_DOC)
    assert response.status_code == 201, response.text
    materialized = response.json()["materialized"]
    assert materialized == {"characters": 1, "creatures": 1, "canon_records": 2}
    with Session(engine_) as session:
        char = session.scalar(select(Character).where(Character.novel_id == novel, Character.name == "Kael"))
        assert char is not None and char.role == "protagonist"
        place = session.scalar(select(CanonRecord).where(CanonRecord.novel_id == novel, CanonRecord.record_type == "place"))
        assert place is not None and place.name == "Ember Court"
        # 'proposed' normalizes to the provisional status vocabulary.
        assert place.status == "provisional"
        assert place.provenance == "agent"


def test_canon_reaccept_is_idempotent(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "canon").id
    _post_version(artifact_id, CANON_DOC)
    _post_version(artifact_id, CANON_DOC)
    with Session(engine_) as session:
        records = session.scalars(select(CanonRecord).where(CanonRecord.novel_id == novel)).all()
        assert len(records) == 2  # place + faction, not duplicated
        chars = session.scalars(select(Character).where(Character.novel_id == novel)).all()
        assert len(chars) == 1


def test_canon_records_feed_novel_detail_and_gate(novel, engine_):
    with Session(engine_) as session:
        artifact_id = _artifact(session, novel, "canon").id
    _post_version(artifact_id, CANON_DOC)
    detail = client.get(f"/api/novels/{novel}").json()
    assert {r["record_type"] for r in detail["canon_records"]} == {"place", "faction"}
    assert {c["name"] for c in detail["characters"]} == {"Kael"}


# ---------------------------------------------------------------------------
# T-058 (REQ-042/043): full World-and-Cast "Add to canon" path.
#
# Simulates exactly what the frontend sends: StageAgentPanel WorldCastView
# creates the `canon` container via POST /novels/{id}/artifacts, then writes
# the accepted document via POST /artifacts/{id}/versions with the
# persistAcceptedArtifact body (origin "agent", approval_status
# "provisional", source_context {run_id, stage_type}). The document is the
# shape ``canonDocument`` serializes — records whose body prose lives in
# ``content`` and whose ``type`` follows the agent output schema
# (character / creature / place / ...). Every typed row materialized must come
# back on GET /novels/{id} so the left nav lists them and the center panel
# can open the detail.
# ---------------------------------------------------------------------------


def _ui_accept_version(artifact_id: int, records: list[dict], run_id: str):
    document = {"records": records}
    return client.post(
        f"/api/artifacts/{artifact_id}/versions",
        json={
            "content": json.dumps(document),
            "origin": "agent",
            "approval_status": "provisional",
            "source_context": {"run_id": run_id, "stage_type": "world_and_cast"},
        },
    )


def test_world_and_cast_accept_materializes_navigable_records(novel):
    created = client.post(f"/api/novels/{novel}/artifacts", json={"kind": "canon"})
    assert created.status_code == 201, created.text
    artifact_id = created.json()["id"]

    first = [
        {
            "name": "Mara",
            "type": "character",
            "content": "Stablehand turned courier.",
            "suggested_status": "provisional",
            "confidence": "medium",
            "relationships": ["apprentice of Bryn"],
            "open_questions": ["Does she know the egg's origin?"],
        },
        # Agent-emitted types can arrive capitalized; the mapping must hold.
        {
            "name": "Vermithrax",
            "type": "Creature",
            "content": "A ridge-back drake guarding the high passes.",
            "suggested_status": "proposed",
            "confidence": "high",
            "relationships": [],
            "open_questions": [],
        },
        {
            "name": "Ember Court",
            "type": "place",
            "content": "Seat of the exiled court.",
            "suggested_status": "provisional",
            "confidence": "medium",
            "relationships": [],
            "open_questions": [],
        },
    ]
    response = _ui_accept_version(artifact_id, first, "run-wc-1")
    assert response.status_code == 201, response.text
    assert response.json()["materialized"] == {
        "characters": 1,
        "creatures": 1,
        "canon_records": 1,
    }

    detail = client.get(f"/api/novels/{novel}")
    assert detail.status_code == 200, detail.text
    body = detail.json()
    mara = next(c for c in body["characters"] if c["name"] == "Mara")
    # The record body must survive into the row — a navigable Character that
    # renders empty in the center detail is a broken accept.
    assert mara["backstory"] == "Stablehand turned courier."
    drake = next(c for c in body["creatures"] if c["name"] == "Vermithrax")
    assert drake["lore_description"] == "A ridge-back drake guarding the high passes."
    court = next(r for r in body["canon_records"] if r["name"] == "Ember Court")
    assert court["record_type"] == "place"
    assert court["provenance"] == "agent"
    assert court["status"] == "provisional"
    assert court["artifact_version_id"] == response.json()["id"]

    # Second "Add to canon" click (WorldCastView re-sends the accumulated
    # document): rows upsert — no duplicates, the new record appears.
    response2 = _ui_accept_version(
        artifact_id,
        first
        + [
            {
                "name": "Bryn",
                "type": "character",
                "content": "Retired warden, Mara's mentor.",
                "suggested_status": "provisional",
                "confidence": "high",
                "relationships": [],
                "open_questions": [],
            }
        ],
        "run-wc-1",
    )
    assert response2.status_code == 201, response2.text
    body2 = client.get(f"/api/novels/{novel}").json()
    assert {c["name"] for c in body2["characters"]} == {"Mara", "Bryn"}
    assert {c["name"] for c in body2["creatures"]} == {"Vermithrax"}
    assert {r["name"] for r in body2["canon_records"]} == {"Ember Court"}


# ---------------------------------------------------------------------------
# Owner-scoped CRUD for typed canon (REQ-043)
# ---------------------------------------------------------------------------


def test_canon_record_crud(novel):
    created = client.post(f"/api/novels/{novel}/canon-records", json={"name": "Old Tongue", "record_type": "terminology", "content": "Magic words"})
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["provenance"] == "writer"
    rid = body["id"]
    patched = client.patch(f"/api/novels/{novel}/canon-records/{rid}", json={"status": "approved"})
    assert patched.status_code == 200 and patched.json()["status"] == "approved"
    assert client.delete(f"/api/novels/{novel}/canon-records/{rid}").status_code == 204
    assert client.patch(f"/api/novels/{novel}/canon-records/{rid}", json={"status": "x"}).status_code == 404


def test_character_and_creature_crud(novel, engine_):
    from app.db.models import Creature

    with Session(engine_) as session:
        creature = Creature(novel_id=novel, name="Griffin")
        session.add(creature)
        session.commit()
        creature_id = creature.id
    created = client.post(f"/api/novels/{novel}/characters", json={"name": "Mira", "role": "mentor"})
    assert created.status_code == 201
    patched = client.patch(f"/api/novels/{novel}/characters/{created.json()['id']}", json={"arc_summary": "Redemption"})
    assert patched.json()["arc_summary"] == "Redemption"
    assert client.patch(f"/api/novels/{novel}/creatures/{creature_id}", json={"ecology": "alpine"}).json()["ecology"] == "alpine"
    assert client.delete(f"/api/novels/{novel}/creatures/{creature_id}").status_code == 204


def test_canon_record_owner_scoped(novel, engine_):
    with Session(engine_) as session:
        record = CanonRecord(novel_id=novel, owner_id=OWNER, record_type="place", name="Secret Vale")
        session.add(record)
        session.commit()
        rid = record.id
    app.dependency_overrides[get_current_user_id] = lambda: "intruder"
    try:
        assert client.patch(f"/api/novels/{novel}/canon-records/{rid}", json={"name": "Hijacked"}).status_code == 403
    finally:
        app.dependency_overrides[get_current_user_id] = lambda: OWNER


# ---------------------------------------------------------------------------
# Per-chapter draft/review scoping (§4.7.4): tasks + agent-runs plumbing
# ---------------------------------------------------------------------------


def _capture_invoke():
    captured = {}

    def invoke(payload):
        captured.clear()
        captured.update(payload)
        return {"result": {"options": []}, "usage": {}}

    return invoke, captured


def test_tasks_seed_manuscript_context_from_chapter(novel, engine_, monkeypatch):
    from app.agents import tasks

    monkeypatch.setattr("app.services.context.retrieve", lambda *a, **k: [])
    monkeypatch.setattr("app.db.models.engine", engine_)
    monkeypatch.setattr("app.services.artifacts.engine", engine_)
    with Session(engine_) as session:
        chapter = Chapter(novel_id=novel, chapter_number=1, title="One", content="Chapter one prose.")
        session.add(chapter)
        session.commit()
        chapter_id = chapter.id

    invoke, captured = _capture_invoke()
    tasks.drafting_partner("continue", novel_id=novel, chapter_id=chapter_id, invoke=invoke)
    assert captured["inputs"]["manuscript_context"] == "Chapter one prose."
    assert captured["inputs"]["chapter_id"] == chapter_id
    # ADR-020: the rest of the context is the compact digest + contract, and the
    # chapter arrives as a bounded excerpt (never the whole artifact dump).
    assert captured["inputs"]["context_contract"]
    assert "approved_plan" not in captured["inputs"]
    assert "approved_canon" not in captured["inputs"]

    # Per-chapter review: the editor sees that chapter's text and provenance.
    tasks.story_editor("continuity", novel_id=novel, chapter_id=chapter_id, invoke=invoke)
    assert captured["inputs"]["manuscript_context"] == "Chapter one prose."
    assert captured["inputs"]["chapter_id"] == chapter_id

    # A chapter of another novel (or a missing one) leaks nothing.
    tasks.story_editor("continuity", novel_id=novel, chapter_id=999, invoke=invoke)
    assert "manuscript_context" not in captured["inputs"]


def test_agent_run_accepts_and_forwards_chapter_id(novel, engine_, monkeypatch):
    from app.api import agent_runs as agent_runs_api

    monkeypatch.setattr(agent_runs_api, "engine", engine_)
    enqueued = []

    class _FakeQueue:
        def enqueue(self, *args, **kwargs):
            enqueued.append(kwargs)

    monkeypatch.setattr(agent_runs_api, "get_queue", lambda *a, **k: _FakeQueue())
    with Session(engine_) as session:
        chapter = Chapter(novel_id=novel, chapter_number=1, title="One", content="Prose.")
        session.add(chapter)
        session.commit()
        chapter_id = chapter.id

    response = client.post(
        f"/api/novels/{novel}/agent-runs",
        json={"agent_id": "drafting_partner", "instruction": "Draft chapter 1", "mode": "draft", "chapter_id": chapter_id},
    )
    assert response.status_code == 202, response.text
    assert enqueued[-1]["chapter_id"] == chapter_id

    # A foreign chapter id is refused before enqueueing.
    rejected = client.post(
        f"/api/novels/{novel}/agent-runs",
        json={"agent_id": "drafting_partner", "chapter_id": 999},
    )
    assert rejected.status_code == 404
    assert len(enqueued) == 1


# ---------------------------------------------------------------------------
# Derived chapter status (§4.7.4 single-source helper) + schema delta pin
# ---------------------------------------------------------------------------


def test_chapter_status_empty_after_story_design_approval(novel, engine_):
    from datetime import datetime

    from app.db.models import WorkflowStage

    with Session(engine_) as session:
        session.add(Chapter(novel_id=novel, chapter_number=1, title="One"))
        session.add(
            WorkflowStage(
                novel_id=novel,
                stage_type="story_design",
                position=2,
                status="approved",
                approved_version_id=None,
            )
        )
        session.commit()
    rows = client.get(f"/api/novels/{novel}/chapters").json()
    assert rows[0]["status"] == "empty"  # story design approved, slot unfilled


def test_chapter_status_needs_review_when_upstream_changed_after_draft(novel, engine_):
    from datetime import datetime

    from app.db.models import ArtifactVersion, WorkflowStage

    with Session(engine_) as session:
        chapter = Chapter(
            novel_id=novel,
            chapter_number=1,
            title="One",
            content="Drafted before the plan changed.",
            created_at=datetime(2026, 1, 1),
            updated_at=datetime(2026, 1, 1),
        )
        session.add(chapter)
        artifact = Artifact(owner_id=OWNER, novel_id=novel, kind="plan")
        session.add(artifact)
        session.flush()
        version = ArtifactVersion(
            artifact_id=artifact.id,
            version_number=1,
            content="revised plan",
            origin="agent",
            approval_status="approved",
            created_at=datetime(2026, 6, 1),  # after the draft
        )
        session.add(version)
        session.flush()
        session.add(
            WorkflowStage(
                novel_id=novel,
                stage_type="story_design",
                position=2,
                status="approved",
                approved_version_id=version.id,
            )
        )
        session.commit()
    rows = client.get(f"/api/novels/{novel}/chapters").json()
    assert rows[0]["status"] == "needs_review"


def test_chapter_status_approved_after_draft_stage_approval(novel, engine_):
    from datetime import datetime

    from app.db.models import WorkflowStage

    with Session(engine_) as session:
        chapter = Chapter(
            novel_id=novel,
            chapter_number=1,
            title="One",
            content="Done.",
            created_at=datetime(2026, 5, 1),
            updated_at=datetime(2026, 5, 1),
        )
        session.add(chapter)
        session.add(
            WorkflowStage(
                novel_id=novel,
                stage_type="draft",
                position=3,
                status="approved",
            )
        )
        session.commit()
    rows = client.get(f"/api/novels/{novel}/chapters").json()
    assert rows[0]["status"] == "approved"


def test_schema_delta_columns_and_table_present():
    slot_cols = {"pov", "tense", "word_count_target", "goal", "obstacle", "outcome"}
    assert slot_cols <= {c.name for c in Chapter.__table__.columns}
    slot_columns = [c for c in Chapter.__table__.columns if c.name in slot_cols]
    assert all(c.nullable for c in slot_columns)  # additive + nullable per spec
    assert "canon_record" in Novel.metadata.tables
    canon_cols = {c.name for c in CanonRecord.__table__.columns}
    assert {
        "novel_id",
        "owner_id",
        "record_type",
        "name",
        "content",
        "status",
        "provenance",
        "artifact_version_id",
    } <= canon_cols
