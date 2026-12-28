"""Fold-on-accept tests (ADR-019 / REQ-044, docs/ARCHITECTURE.md §4.8.1).

The accepted candidate *is* the fold: answers land in the brief/canon/plan
artifact content and in the materialized typed rows / chapter slots. There is no
Q/A artifact kind, no Q/A table, and the raw clarification transcript never
becomes downstream context.
"""

import json
import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from sqlalchemy import create_engine, inspect, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.db.models import (  # noqa: E402
    ARTIFACT_KINDS,
    Artifact,
    ArtifactVersion,
    Base,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    WorkflowStage,
)
from app.services import context  # noqa: E402
from app.services.artifacts import get_approved_artifact  # noqa: E402
from app.services.materialize import (  # noqa: E402
    materialize_canon_records,
    materialize_plan_slots,
    parse_document,
)
from app.services.versioning import snapshot  # noqa: E402

OWNER = "fold-owner"

# The Brief Coach's folded candidate: the author's answers are already *in* the
# fields — nothing else has to be stored for them to survive a reload.
FOLDED_BRIEF = {
    "premise": "A storm-born heir must choose between her court and her sea.",
    "audience": "adult",
    "subgenre": "epic fantasy",
    "time_period": "age of sail",
    "tone": "melancholy, political",
    "viewpoint": "third limited",
    "theme": "inheritance and duty",
    "scope": "trilogy",
    "constraints": "no graphic violence",
    "ending": "ambiguous, bittersweet",
    "open_questions": ["Who raised her?"],
}

FOLDED_CANON = {
    "records": [
        {
            "type": "character",
            "name": "Ilya",
            # Answered open question: her motivation, folded into the record body.
            "content": "Motivation: reclaim the tide-throne to protect her crew.",
            "personality": "guarded",
            "suggested_status": "approved",
            "open_questions": [],
        },
        {
            "type": "creature",
            "name": "Vorath",
            # Answered open question: what it hunts, folded into the dossier.
            "content": "Hunts by the scent of salt blood; ecology: reef apex predator.",
            "suggested_status": "provisional",
        },
        {
            "type": "magic_rule",
            "name": "Ice Debt",
            # Answered open question: the cost of the magic.
            "content": "Every spell costs the caster one memory.",
            "suggested_status": "approved",
        },
    ]
}

FOLDED_PLAN = {
    "series_direction": "Trilogy, book one ends mid-ascension.",
    "book_question": "Can she rule without drowning her crew?",
    "book_ending": "ambiguous, bittersweet",
    "outline": [
        {
            "chapter_number": 1,
            "title": "The Crossing",
            "pov": "third limited",
            "tense": "past",
            "word_count_target": 3000,
            # Answered structure question: the chapter's goal/obstacle.
            "goal": "Reach the drowned court.",
            "obstacle": "The tide-wardens know her face.",
            "outcome": "She is announced, not arrested.",
        }
    ],
}


@pytest.fixture
def engine_():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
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
def session(engine_):
    with Session(engine_) as session:
        yield session


@pytest.fixture
def novel(session):
    row = Novel(owner_id=OWNER, title="Untitled", synopsis="A storm-born heir.")
    session.add(row)
    session.commit()
    session.refresh(row)
    return row.id


def _accept(session, novel_id, kind, document):
    artifact = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind, current_version_number=0)
    session.add(artifact)
    session.commit()
    content = document if isinstance(document, str) else json.dumps(document)
    return snapshot(session, artifact.id, content, origin="agent", source_context={"run_id": "run-fold", "stage_type": kind})


# ---------------------------------------------------------------------------
# No separate Q/A store
# ---------------------------------------------------------------------------


def test_no_qa_artifact_kind_or_table_exists():
    """ADR-019: the fold rides on the artifacts; no ``qa``/``qa_history`` store."""
    assert not {"qa", "qa_history", "q_a", "transcript", "clarifications"} & set(ARTIFACT_KINDS)
    assert not any("qa" in table or "clarif" in table for table in Base.metadata.tables)


def test_accepting_leaves_only_artifact_and_version_rows(session, novel, engine_):
    _accept(session, novel, "brief", FOLDED_BRIEF)
    _accept(session, novel, "canon", FOLDED_CANON)
    _accept(session, novel, "plan", FOLDED_PLAN)
    tables = set(inspect(engine_).get_table_names())
    assert not any("qa" in name or "clarif" in name or "transcript" in name for name in tables)
    # The answers live in versioned artifact content only.
    assert session.scalar(select(ArtifactVersion).where(ArtifactVersion.version_number == 1)) is not None


# ---------------------------------------------------------------------------
# Where each answer lands
# ---------------------------------------------------------------------------


def test_brief_answers_are_durable_in_the_accepted_version(session, novel):
    version = _accept(session, novel, "brief", FOLDED_BRIEF)
    stored = json.loads(version.content)
    # Reload path: every answered field is the field's value (no Q/A list).
    assert stored["ending"] == "ambiguous, bittersweet"
    assert stored["time_period"] == "age of sail"
    assert stored["viewpoint"] == "third limited"
    assert get_approved_artifact(novel, "brief", session=session) == version.content


def test_canon_answers_materialize_into_typed_records(session, novel):
    version = _accept(session, novel, "canon", FOLDED_CANON)
    counts = materialize_canon_records(
        session, novel, OWNER, parse_document(version.content), artifact_version_id=version.id
    )
    assert counts == {"characters": 1, "creatures": 1, "canon_records": 1}
    character = session.scalar(select(Character).where(Character.novel_id == novel, Character.name == "Ilya"))
    # The per-record open question's answer is inside the record, not beside it.
    assert "reclaim the tide-throne" in character.backstory
    creature = session.scalar(select(Creature).where(Creature.novel_id == novel, Creature.name == "Vorath"))
    assert "reef apex predator" in creature.lore_description
    rule = session.scalar(select(CanonRecord).where(CanonRecord.name == "Ice Debt"))
    assert "one memory" in rule.content
    assert rule.artifact_version_id == version.id


def test_plan_answers_materialize_into_chapter_slots(session, novel):
    version = _accept(session, novel, "plan", FOLDED_PLAN)
    assert materialize_plan_slots(session, novel, parse_document(version.content)) == 1
    chapter = session.scalar(select(Chapter).where(Chapter.novel_id == novel, Chapter.chapter_number == 1))
    # The structure answers (goal/obstacle/outcome/pov/tense/target) are slots.
    assert chapter.goal == "Reach the drowned court."
    assert chapter.obstacle == "The tide-wardens know her face."
    assert chapter.outcome == "She is announced, not arrested."
    assert (chapter.pov, chapter.tense, chapter.word_count_target) == ("third limited", "past", 3000)
    # Re-accepting a revised plan is idempotent and never wipes drafted prose.
    chapter.content = "Drafted prose stays."
    session.commit()
    assert materialize_plan_slots(session, novel, parse_document(version.content)) == 1
    session.expire_all()
    again = session.scalar(select(Chapter).where(Chapter.novel_id == novel, Chapter.chapter_number == 1))
    assert again.content == "Drafted prose stays."
    assert session.scalar(select(Chapter).where(Chapter.novel_id == novel)) is again  # still one row


# ---------------------------------------------------------------------------
# The transcript never becomes downstream context
# ---------------------------------------------------------------------------


def test_raw_transcript_is_never_downstream_context(session, novel, monkeypatch):
    """A Q/A-shaped string in an artifact is dropped; answers stay folded."""
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: [])
    transcript = "Q: What is her motivation?\nA: Reclaim the tide-throne."
    _accept(session, novel, "brief", {"premise": "A storm-born heir.", "answer_notes": transcript})
    _accept(session, novel, "canon", {"records": [
        {"type": "character", "name": "Ilya", "content": transcript, "suggested_status": "approved"},
    ]})

    assembled = context.build_context_manifest(novel, "story_architect", session=session)
    rendered = json.dumps({key: value for key, value in assembled.items() if key != "manifest"}, default=str)
    assert "What is her motivation?" not in rendered
    assert "premise: A storm-born heir." in assembled["digest"]
    assert assembled["manifest"]["raw_qa_tokens"] == 0
    assert assembled["manifest"]["raw_qa_lines_dropped"] >= 1
