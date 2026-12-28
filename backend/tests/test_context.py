"""Compact-context assembly tests (ADR-019/ADR-020, docs/ARCHITECTURE.md §4.8.2).

Covers the NFR-014 budgets (digest target/cap, typed top-K bodies, chapter cap,
total cap), the graceful-truncation priority (digest → retrieved → manuscript)
with the author-visible exclusion note, the no-raw-Q/A invariant, the
do-not-re-ask ``context_contract`` injection and the ``ContextManifest`` record
the worker persists.

Everything runs against in-memory SQLite sessions plus a stubbed
``app.services.context.retrieve`` — no provider, no Postgres, no embeddings.
"""

import inspect
import json
import math
import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.agents.prompts import get_context_contract, get_context_contract_version, load_prompts  # noqa: E402
from app.db.models import (  # noqa: E402
    ARTIFACT_KINDS,
    Base,
    Artifact,
    ArtifactVersion,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    WorkflowStage,
)
from app.services import context  # noqa: E402
from app.services.versioning import snapshot  # noqa: E402

OWNER = "context-owner"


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
    row = Novel(
        owner_id=OWNER,
        title="The Drowned Court",
        genre="epic fantasy",
        tone="melancholy, political",
        themes="inheritance, duty",
        synopsis="A storm-born heir returns to a court under the sea.",
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    return row.id


def _accept(session, novel_id, kind, content, origin="agent"):
    """Accept an artifact document (JSON dicts are serialized like the UI does)."""
    artifact = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind, current_version_number=0)
    session.add(artifact)
    session.commit()
    payload = content if isinstance(content, str) else json.dumps(content)
    return snapshot(session, artifact.id, payload, origin=origin)


def _stage(session, novel_id, stage_type, position, status="approved", approved_version_id=None):
    stage = WorkflowStage(
        novel_id=novel_id,
        stage_type=stage_type,
        position=position,
        status=status,
        approved_version_id=approved_version_id,
    )
    session.add(stage)
    session.commit()
    return stage


def _no_retrieval(monkeypatch):
    monkeypatch.setattr(context, "retrieve", lambda *args, **kwargs: [])


def _bodies(count, *, length=1200, distance_step=0.01):
    return [
        {
            "id": f"vec-{index}",
            "text": f"Body {index}: " + ("x" * (length - 10)),
            "metadata": {"name": f"Record {index}", "type": "magic_rule", "status": "approved"},
            "distance": index * distance_step,
        }
        for index in range(1, count + 1)
    ]


# ---------------------------------------------------------------------------
# Token estimator + server-side budget config
# ---------------------------------------------------------------------------


def test_estimate_tokens_is_quarter_chars():
    assert context.estimate_tokens("") == 0
    assert context.estimate_tokens(None) == 0
    assert context.estimate_tokens("abcd") == 1
    assert context.estimate_tokens("abcde") == 2  # ceil, never floor
    assert context.estimate_tokens("a" * 4001) == math.ceil(4001 / 4)


def test_budgets_are_server_side_constants_not_caller_arguments():
    """NFR-014: no caller (API, task or client) can pass a budget/k/max_chars."""
    params = inspect.signature(context.build_context_manifest).parameters
    assert list(params) == ["novel_id", "agent_id", "mode", "chapter_id", "instruction", "session"]
    for forbidden in ("k", "max_chars", "budget", "budgets", "tokens", "cap"):
        assert forbidden not in params
    budgets = context.budgets()
    assert budgets["digest_target_tokens"] == 2000
    assert budgets["digest_cap_tokens"] == 4000
    assert budgets["retrieved_group_cap_tokens"] == 8000
    assert budgets["chapter_cap_tokens"] == 8000
    assert budgets["total_cap_tokens"] == 16000
    assert budgets["retrieval_top_k"] == 8


# ---------------------------------------------------------------------------
# Digest composition: fields + index + slots, never bodies
# ---------------------------------------------------------------------------


def test_digest_carries_brief_fields_canon_index_and_plan_slots(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    _accept(session, novel, "brief", '{"title": "The Drowned Court", "pov": "third limited", "ending": "ambiguous"}')
    _stage(session, novel, "creative_brief", 0, "approved")
    session.add(Character(novel_id=novel, name="Kael", role="protagonist"))
    session.add(Creature(novel_id=novel, name="Vorath"))
    session.add(CanonRecord(novel_id=novel, owner_id=OWNER, record_type="magic_rule", name="Ice Debt", content="Every spell costs a memory, in full detail.", status="approved"))
    session.add(Chapter(novel_id=novel, chapter_number=1, title="The Crossing", pov="third_limited", tense="past", word_count_target=3000, content="Chapter prose that must never enter the digest."))
    session.commit()

    assembled = context.build_context_manifest(novel, "story_architect", None, None, session=session)
    digest = assembled["digest"]
    assert "# Established brief" in digest
    assert "title: The Drowned Court" in digest
    assert "ending: ambiguous" in digest
    assert "# Canon index (name | type | status)" in digest
    assert "Kael | character | provisional" in digest
    assert "Vorath | creature | provisional" in digest
    assert "Ice Debt | magic_rule | approved" in digest
    assert "# Plan slots (chapter | title | pov | tense | target words)" in digest
    assert "1 | The Crossing | third_limited | past | 3000" in digest
    # Bodies and prose are not inlined anywhere in the assembled context.
    assert "Every spell costs a memory" not in digest
    assert "Chapter prose that must never enter" not in digest


def test_canon_record_status_follows_the_approved_stage(session, novel, monkeypatch):
    """Character/creature rows have no own status: the canon stage decides it."""
    _no_retrieval(monkeypatch)
    session.add(Character(novel_id=novel, name="Kael"))
    session.add(Creature(novel_id=novel, name="Vorath"))
    session.commit()
    digest = context.build_context_manifest(novel, "story_architect", session=session)["digest"]
    assert "Kael | character | provisional" in digest
    _stage(session, novel, "world_and_cast", 1, "approved")
    digest = context.build_context_manifest(novel, "story_architect", session=session)["digest"]
    assert "Kael | character | approved" in digest
    assert "Vorath | creature | approved" in digest


def test_digest_is_exactly_the_novel_fields_when_nothing_is_accepted(session, engine_, monkeypatch):
    """Compact shape check: no artifacts, no typed rows → one brief line."""
    _no_retrieval(monkeypatch)
    with Session(engine_) as writer:
        row = Novel(owner_id=OWNER, title="Only A Title", genre=None, tone="   ", themes="", synopsis=None)
        writer.add(row)
        writer.commit()
        novel_id = row.id

    assembled = context.build_context_manifest(novel_id, "story_architect", session=session)
    assert assembled["digest"] == "# Established brief\ntitle: Only A Title"
    assert assembled["retrieved"] == []
    assert assembled["chapter"] is None
    assert assembled["manifest"]["digest"]["counts"] == {"brief_fields": 1, "canon_records": 0, "plan_slots": 0}
    assert assembled["manifest"]["degraded"] is False
    assert assembled["manifest"]["exclusion_note"] is None


def test_plain_text_brief_document_is_one_capped_line(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    _no_retrieval(monkeypatch)
    _accept(session, novel, "brief", "A drowned court " * 400)
    digest = context.build_context_manifest(novel, "world_and_cast_builder", session=session)["digest"]
    lines = [line for line in digest.splitlines() if line.startswith("brief:")]
    assert len(lines) == 1
    assert lines[0].startswith("brief: A drowned court")
    # A 5,200-character brief document is capped, not inlined (NFR-014).
    assert len(lines[0]) <= context.BRIEF_DOC_CHAR_CAP + len("brief: ") + 1


def test_each_brief_field_value_is_capped(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    _accept(session, novel, "brief", {"premise": "long " * 2000, "pov": "third limited"})
    digest = context.build_context_manifest(novel, "story_architect", session=session)["digest"]
    premise_line = [line for line in digest.splitlines() if line.startswith("premise:")][0]
    assert len(premise_line) <= context.BRIEF_FIELD_CHAR_CAP + len("premise: ") + 1
    assert "pov: third limited" in digest


def test_large_canon_stays_within_the_digest_target(session, novel, monkeypatch):
    """≈50 canon records digest as an index: ≤2,000 tokens, no bodies (NFR-014)."""
    _no_retrieval(monkeypatch)
    for index in range(1, 51):
        session.add(CanonRecord(novel_id=novel, owner_id=OWNER, record_type="place", name=f"Beacon {index:02d}", content="y" * 4000))
    session.commit()

    assembled = context.build_context_manifest(novel, "story_architect", session=session)
    digest_tokens = context.estimate_tokens(assembled["digest"])
    assert digest_tokens <= context.DIGEST_TARGET_TOKENS
    assert assembled["manifest"]["digest"]["over_target"] is False
    assert assembled["manifest"]["digest"]["counts"]["canon_records"] == 50
    assert "yyyy" not in assembled["digest"]
    # Every record is still *named* in the digest even though only K bodies can be sent.
    assert "Beacon 50 | place | provisional" in assembled["digest"]


# ---------------------------------------------------------------------------
# Typed top-K retrieval
# ---------------------------------------------------------------------------


def test_retrieval_is_top_k_and_similarity_ordered(session, novel, monkeypatch):
    hits = _bodies(30, length=400)
    captured = {}

    def fake(kind, query, novel_id, k, max_chars):
        captured.update(kind=kind, query=query, novel_id=novel_id, k=k, max_chars=max_chars)
        return hits

    monkeypatch.setattr(context, "retrieve", fake)
    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", instruction="storm omens", session=session)

    assert captured["k"] == context.RETRIEVAL_TOP_K
    assert captured["novel_id"] == novel  # project-filtered, NFR-006
    assert "storm omens" in captured["query"]
    assert len(assembled["retrieved"]) <= 8
    distances = [body["distance"] for body in assembled["retrieved"]]
    assert distances == sorted(distances)  # best matches first


def test_beyond_top_k_hits_are_aggregated_not_sent(session, novel, monkeypatch):
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: _bodies(20, length=200))
    assembled = context.build_context_manifest(novel, "story_editor", session=session)
    manifest = assembled["manifest"]
    assert len(assembled["retrieved"]) <= context.RETRIEVAL_TOP_K
    assert manifest["retrieval"]["beyond_top_k"] == 20 - context.RETRIEVAL_TOP_K
    assert manifest["retrieval"]["candidates"] == 20


def test_digest_plus_retrieved_group_is_capped(session, novel, monkeypatch):
    """ARCH §4.8.2: digest + bodies ≤ 8,000 tokens."""
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: _bodies(8, length=60000))
    assembled = context.build_context_manifest(novel, "drafting_partner", session=session)
    tokens = assembled["manifest"]["tokens"]
    assert tokens["digest"] + tokens["retrieved"] <= context.RETRIEVED_GROUP_CAP_TOKENS
    # The bodies that did not fit whole were cut, not silently dropped.
    assert any(row["section"] == "retrieved" for row in assembled["manifest"]["truncated"])


def test_bodies_are_deduplicated_across_retrieval_kinds(session, novel, monkeypatch):
    shared = {"id": "same-vec", "text": "One body", "metadata": {"name": "Shared", "type": "place"}, "distance": 0.5}
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: [shared])
    assembled = context.build_context_manifest(novel, "drafting_partner", session=session)
    assert [body["ref"] for body in assembled["retrieved"]] == ["same-vec"]


def test_retrieval_failure_degrades_the_run_not_breaks_it(session, novel, monkeypatch):
    def boom(kind, query, novel_id, k, max_chars):
        raise RuntimeError("embedding provider down")

    monkeypatch.setattr(context, "retrieve", boom)
    assembled = context.build_context_manifest(novel, "drafting_partner", session=session)
    manifest = assembled["manifest"]
    assert assembled["retrieved"] == []
    assert set(manifest["retrieval"]["failed_kinds"]) == {"world", "magic", "creature", "character", "timeline"}
    assert manifest["degraded"] is True
    assert "retrieval was unavailable" in manifest["exclusion_note"]


def test_agents_without_retrieval_scopes_send_no_bodies(session, novel, monkeypatch):
    calls = []
    monkeypatch.setattr(context, "retrieve", lambda *args, **kwargs: calls.append(args) or [])
    assembled = context.build_context_manifest(novel, "brief_coach", session=session)
    assert calls == []
    assert assembled["retrieved"] == []


# ---------------------------------------------------------------------------
# Chapter block + novel scoping
# ---------------------------------------------------------------------------


def test_selected_chapter_is_included_and_capped(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    chapter = Chapter(novel_id=novel, chapter_number=3, title="Tides", content="s" * (context.CHAPTER_CAP_TOKENS * context.CHARS_PER_TOKEN + 5000))
    session.add(chapter)
    session.commit()

    assembled = context.build_context_manifest(novel, "drafting_partner", "continue", chapter.id, session=session)
    assert context.estimate_tokens(assembled["chapter"]) <= context.CHAPTER_CAP_TOKENS
    assert assembled["chapter_number"] == 3
    rows = [row for row in assembled["manifest"]["truncated"] if row["section"] == "chapter"]
    assert rows and rows[0]["name"].startswith("Chapter 3: Tides")
    assert rows[0]["from_tokens"] > context.CHAPTER_CAP_TOKENS
    # The chapter block has its own cap inside the total budget, so nothing else
    # had to be dropped: only the excerpt is cut and the note names it (§4.8.2).
    assert assembled["manifest"]["excluded"] == []
    assert assembled["manifest"]["degraded"] is True
    assert "Chapter 3: Tides truncated" in assembled["exclusion_note"]
    assert "to fit the context budget (16,000 tokens)" in assembled["exclusion_note"]


def test_chapter_lookup_never_leaks_another_novels_text(session, novel, engine_, monkeypatch):
    _no_retrieval(monkeypatch)
    with Session(engine_) as other:
        foreign_novel = Novel(owner_id="someone-else", title="Other")
        other.add(foreign_novel)
        other.commit()
        foreign_chapter = Chapter(novel_id=foreign_novel.id, chapter_number=1, content="Private prose of another author.")
        other.add(foreign_chapter)
        other.commit()
        foreign_id = foreign_chapter.id

    assembled = context.build_context_manifest(novel, "story_editor", "continuity", foreign_id, session=session)
    assert assembled["chapter"] is None
    assert "Private prose" not in assembled["digest"]
    assert assembled["manifest"]["chapter"]["requested"] is True
    assert assembled["manifest"]["chapter"]["found"] is False


def test_mode_and_chapter_are_recorded_in_the_manifest(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    chapter = Chapter(novel_id=novel, chapter_number=2, title="Ash", content="Short prose.")
    session.add(chapter)
    session.commit()
    manifest = context.build_context_manifest(novel, "drafting_partner", "rewrite", chapter.id, session=session)["manifest"]
    assert manifest["agent_id"] == "drafting_partner"
    assert manifest["mode"] == "rewrite"
    assert manifest["chapter_id"] == chapter.id
    assert manifest["novel_id"] == novel


# ---------------------------------------------------------------------------
# No-raw-Q/A invariant (ADR-019 / NFR-014)
# ---------------------------------------------------------------------------


def test_folded_answers_land_in_the_digest_and_the_transcript_does_not(session, novel, monkeypatch):
    """ADR-019/REQ-044: Accept versions the *folded* fields; the Q/A never travels on."""
    _no_retrieval(monkeypatch)
    _accept(
        session,
        novel,
        "brief",
        {
            "premise": "A heir returns home.",
            "tone": "melancholy",
            "ending": "ambiguous",
            "notes": "Q: What is the ending?\nA: Ambiguous, bittersweet.\nKeep the drowned-city imagery.",
        },
    )
    assembled = context.build_context_manifest(novel, "story_architect", session=session)
    digest = assembled["digest"]

    # The folded answers are the established facts (the brief's own fields).
    assert "premise: A heir returns home." in digest
    assert "ending: ambiguous" in digest
    assert "notes: Keep the drowned-city imagery." in digest
    # The raw transcript lines are dropped on the way in.
    assert "What is the ending?" not in digest
    assert "notes: Q:" not in digest
    assert "A: Ambiguous" not in digest
    # Nothing else in the assembled payload carries the transcript either.
    joined = json.dumps(assembled, default=str)
    assert "Q: What is the ending?" not in joined
    assert assembled["manifest"]["raw_qa_tokens"] == 0
    assert assembled["manifest"]["raw_qa_lines_dropped"] == 2


def test_qa_tagged_vectors_are_not_a_retrieval_source(session, novel, monkeypatch):
    """ADR-019: even a stray Q/A-shaped embedding never reaches the context."""
    hits = [
        {"id": "qa-1", "text": "Q: Who is the mentor?\nA: Her uncle.", "metadata": {"name": "Clarifications", "type": "qa"}, "distance": 0.01},
        {"id": "c-1", "text": "The uncle is a former tide-priest.", "metadata": {"name": "Uncle", "type": "character"}, "distance": 0.4},
    ]
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: hits)
    assembled = context.build_context_manifest(novel, "story_architect", session=session)
    assert [body["name"] for body in assembled["retrieved"]] == ["Uncle"]
    assert assembled["manifest"]["raw_qa_tokens"] == 0


def test_qa_artifact_kind_and_table_do_not_exist():
    """The fold has no separate store (ADR-019 / REQ-044)."""
    assert not {"qa", "qa_history", "transcript", "clarifications"} & set(ARTIFACT_KINDS)
    tables = set(Base.metadata.tables)
    assert not any("qa" in name for name in tables)
    assert not any(name.startswith("clarif") for name in tables)


# ---------------------------------------------------------------------------
# Context contract
# ---------------------------------------------------------------------------


def test_context_contract_is_injected_and_version_stamped(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    assembled = context.build_context_manifest(novel, "story_editor", "continuity", session=session)
    contract = get_context_contract()
    assert assembled["context_contract"] == contract
    assert "do not re-ask" in contract.lower()
    assert "flag the conflict" in contract.lower()
    # The contract is versioned config (ADR-009 prompts loader), not inline code.
    assert load_prompts()["context_contract"]["version"] == get_context_contract_version()
    assert assembled["manifest"]["contract_version"] == get_context_contract_version()


def test_prompts_bumped_for_the_compact_context_contract():
    prompts = load_prompts()
    assert prompts["version"] >= "0.6"
    assert any("established" in rule.lower() for rule in prompts["shared_rules"])
    for agent_id in ("brief_coach", "world_and_cast_builder", "story_architect", "drafting_partner", "story_editor"):
        assert "context_contract" in prompts["agents"][agent_id]["inputs"], agent_id
    for agent_id in ("world_and_cast_builder", "story_architect", "drafting_partner", "story_editor"):
        assert "context_digest" in prompts["agents"][agent_id]["inputs"], agent_id
        assert "approved_brief" not in prompts["agents"][agent_id]["inputs"], agent_id


# ---------------------------------------------------------------------------
# Manifest record
# ---------------------------------------------------------------------------


def test_manifest_records_versions_included_truncated_excluded_and_tokens(session, novel, monkeypatch):
    version = _accept(session, novel, "brief", {"title": "The Drowned Court", "pov": "third limited"})
    _stage(session, novel, "creative_brief", 0, "approved", approved_version_id=version.id)
    _accept(session, novel, "canon", "APPROVED-CANON")
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: [] if kind != "magic" else _bodies(2, length=200))

    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", session=session)
    manifest = assembled["manifest"]
    kinds = {row["kind"]: row for row in manifest["artifacts"]}
    assert {"brief", "canon"} <= set(kinds)
    assert kinds["brief"]["version_number"] == version.version_number
    assert kinds["brief"]["origin"] == "agent"
    assert kinds["brief"]["approval_status"] == "provisional"
    assert {row["kind"] for row in manifest["artifacts"]} == {"brief", "canon"}  # no plan accepted yet
    assert manifest["included"] and all({"name", "type", "status", "source"} <= set(row) for row in manifest["included"])
    assert manifest["truncated"] == []
    assert manifest["excluded"] == []
    assert manifest["exclusion_note"] is None
    assert manifest["degraded"] is False
    tokens = manifest["tokens"]
    assert tokens["total"] == tokens["digest"] + tokens["retrieved"] + tokens["chapter"]
    assert tokens["total"] + tokens["headroom"] == manifest["cap_tokens"]
    assert context.manifest_is_json_safe(manifest)


# ---------------------------------------------------------------------------
# Graceful truncation (shrunk budgets exercise the shed order)
# ---------------------------------------------------------------------------


def test_truncation_priority_digest_then_retrieved_then_manuscript(session, novel, monkeypatch):
    """With a tight budget the digest survives, bodies drop, then the prose is cut."""
    monkeypatch.setattr(context, "DIGEST_TARGET_TOKENS", 40)
    monkeypatch.setattr(context, "DIGEST_CAP_TOKENS", 60)
    monkeypatch.setattr(context, "RETRIEVED_GROUP_CAP_TOKENS", 8000)
    monkeypatch.setattr(context, "CHAPTER_CAP_TOKENS", 200)
    monkeypatch.setattr(context, "TOTAL_CAP_TOKENS", 2000)
    _accept(session, novel, "brief", {"title": "The Drowned Court", "themes": "duty"})
    for index in range(1, 13):
        session.add(CanonRecord(novel_id=novel, owner_id=OWNER, record_type="place", name=f"Beacon {index}", content="z" * 400))
    session.add(Chapter(novel_id=novel, chapter_number=4, title="Depths", content="p" * 20000))
    session.commit()
    chapter_id = session.query(Chapter).first().id
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: _bodies(8, length=1200))

    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", chapter_id, session=session)
    manifest = assembled["manifest"]
    # 1. the digest is trimmed to its own cap but never dropped, and its brief
    #    block (the established facts) survives;
    assert "title: The Drowned Court" in assembled["digest"]
    assert context.estimate_tokens(assembled["digest"]) <= 60
    # 2. retrieved bodies shed lowest-relevance-first until the total fits;
    assert manifest["tokens"]["total"] <= 2000
    excluded_names = {row["name"] for row in manifest["excluded"]}
    assert "Record 1" not in excluded_names
    assert excluded_names & {"Record 6", "Record 7", "Record 8"}
    kept_distances = [body["distance"] for body in assembled["retrieved"]]
    assert kept_distances == sorted(kept_distances)
    # 3. the manuscript excerpt is cut to the remaining room, and
    assert context.estimate_tokens(assembled["chapter"]) <= 200
    # 4. everything shed is named for the author (NFR-015).
    assert manifest["degraded"] is True
    assert "to fit the context budget (2,000 tokens)" in manifest["exclusion_note"]
    assert "Chapter 4: Depths truncated" in manifest["exclusion_note"]
    assert "canon records excluded" in manifest["exclusion_note"]


def test_digest_overflow_drops_lower_priority_lines_first(session, novel, monkeypatch):
    """Plan slots shed before canon index lines; brief lines are never shed."""
    _no_retrieval(monkeypatch)
    _accept(session, novel, "brief", {"title": "The Drowned Court"})
    session.add(CanonRecord(novel_id=novel, owner_id=OWNER, record_type="place", name="Ash Court", content="x" * 400))
    for index in range(1, 9):
        session.add(Chapter(novel_id=novel, chapter_number=index, title=f"Chapter {index} with a fairly long title", content=None))
    session.commit()
    monkeypatch.setattr(context, "DIGEST_CAP_TOKENS", 40)

    assembled = context.build_context_manifest(novel, "story_architect", session=session)
    digest = assembled["digest"]
    excluded = assembled["manifest"]["excluded"]
    # The brief block survives the trim; the plan grid is shed first, then canon.
    assert "title: The Drowned Court" in digest
    assert excluded
    assert excluded[0]["section"] == "plan"
    assert all(row["section"] in {"plan", "canon"} for row in excluded)
    assert context.estimate_tokens(digest) <= 40
    assert "digest line" in assembled["exclusion_note"]


def test_chapter_only_cut_keeps_the_digest_and_bodies(session, novel, monkeypatch):
    _no_retrieval(monkeypatch)
    _accept(session, novel, "brief", {"title": "The Drowned Court"})
    session.add(Chapter(novel_id=novel, chapter_number=1, title="One", content="q" * 30000))
    session.commit()
    chapter_id = session.query(Chapter).first().id
    monkeypatch.setattr(context, "CHAPTER_CAP_TOKENS", 500)

    assembled = context.build_context_manifest(novel, "drafting_partner", "continue", chapter_id, session=session)
    assert context.estimate_tokens(assembled["chapter"]) <= 500
    assert "title: The Drowned Court" in assembled["digest"]
    assert assembled["manifest"]["tokens"]["total"] <= context.TOTAL_CAP_TOKENS


def test_manifest_token_totals_are_internally_consistent(session, novel, monkeypatch):
    """The manifest is the authority the panel renders: counts + headroom."""
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: [] if kind != "magic" else _bodies(2, length=400))
    _accept(session, novel, "brief", {"title": "The Drowned Court"})
    session.add(Chapter(novel_id=novel, chapter_number=1, title="One", content="p" * 800))
    session.commit()
    chapter_id = session.query(Chapter).first().id

    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", chapter_id, session=session)
    manifest = assembled["manifest"]
    tokens = manifest["tokens"]
    assert tokens["total"] == tokens["digest"] + tokens["retrieved"] + tokens["chapter"] > 0
    assert tokens["total"] + tokens["headroom"] == manifest["cap_tokens"] == context.TOTAL_CAP_TOKENS
    assert manifest["budgets"]["retrieval_top_k"] == context.RETRIEVAL_TOP_K
    assert manifest["digest"]["cap_tokens"] == context.DIGEST_CAP_TOKENS
    assert {row["kind"] for row in manifest["artifacts"]} == {"brief"}
    assert [row["source"] for row in manifest["included"] if row["source"] == "retrieved"]
    assert manifest["raw_qa_tokens"] == 0


def test_total_cap_is_never_exceeded_for_any_input_shape(session, novel, monkeypatch):
    _accept(session, novel, "brief", {f"field_{index}": ("value " * 60) for index in range(40)})
    for index in range(1, 61):
        session.add(CanonRecord(novel_id=novel, owner_id=OWNER, record_type="place", name=f"Place {index}", content="c" * 3000))
    session.add(Chapter(novel_id=novel, chapter_number=1, title="Endless", content="t" * 200000))
    session.commit()
    chapter_id = session.query(Chapter).first().id
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: _bodies(9, length=20000))

    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", chapter_id, session=session)
    manifest = assembled["manifest"]
    assert manifest["tokens"]["total"] <= context.TOTAL_CAP_TOKENS
    assert manifest["tokens"]["digest"] <= context.DIGEST_CAP_TOKENS
    assert len(manifest["included"]) <= context.RETRIEVAL_TOP_K + 400


# ---------------------------------------------------------------------------
# Degradation paths
# ---------------------------------------------------------------------------


def test_no_novel_still_carries_the_contract(session):
    assembled = context.build_context_manifest(None, "story_architect", session=session)
    assert assembled["digest"] == ""
    assert assembled["retrieved"] == []
    assert assembled["chapter"] is None
    assert assembled["context_contract"]
    assert assembled["manifest"]["exclusion_note"]
    assert assembled["manifest"]["raw_qa_tokens"] == 0


def test_unreachable_store_degrades_instead_of_losing_the_run(monkeypatch):
    """No tables behind the engine: assembly reports the degradation, no raise."""
    import app.db.models as models

    bare = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    monkeypatch.setattr(models, "engine", bare)
    monkeypatch.setattr("app.services.artifacts.engine", bare)
    monkeypatch.setattr(context, "retrieve", lambda *args, **kwargs: [])

    assembled = context.build_context_manifest(1234, "drafting_partner", "draft")
    manifest = assembled["manifest"]
    assert assembled["digest"] == ""
    assert manifest["degraded"] is True
    assert "Story context was unavailable" in manifest["exclusion_note"]
    assert assembled["context_contract"]


def test_retrieve_may_not_receive_budget_arguments_from_callers():
    """The retrieval cap lives in the service, not in the task layer."""
    params = inspect.signature(context.retrieve).parameters
    assert {"k", "max_chars"} <= set(params)
    assert context.RETRIEVED_BODY_CHAR_CAP > 0


def test_large_canon_plus_transcript_history_stays_in_budget(session, novel, monkeypatch):
    """ARCH §4.8.5 compact-context check: 50 records + a Q/A history, all budgets.

    (a) digest ≤2,000 tokens with the canon as a name/type/status index,
    (b) retrieved ≤K=8, (c) total ≤16,000, (d) raw-Q/A tokens = 0,
    (e) the do-not-re-ask / flag-conflict contract is present.
    """
    for index in range(1, 51):
        session.add(
            CanonRecord(
                novel_id=novel,
                owner_id=OWNER,
                record_type="place",
                name=f"Beacon {index:02d}",
                content=("A lighthouse of the old realm. " * 30),
                status="approved",
            )
        )
    _accept(session, novel, "brief", {"premise": "An heir returns.", "notes": "Q: Which heir?\nA: The storm-born one."})
    _accept(session, novel, "canon", "APPROVED-CANON " * 5000)
    _accept(session, novel, "plan", "APPROVED-PLAN " * 5000)
    _stage(session, novel, "world_and_cast", 1, "approved")
    session.add(Chapter(novel_id=novel, chapter_number=1, title="One", content="prose " * 30000))
    session.commit()
    chapter_id = session.query(Chapter).first().id
    monkeypatch.setattr(context, "retrieve", lambda kind, query, novel_id, k, max_chars: _bodies(30, length=4000))

    assembled = context.build_context_manifest(novel, "drafting_partner", "draft", chapter_id, session=session)
    manifest = assembled["manifest"]
    # (a) digest budget, index-only canon
    assert manifest["tokens"]["digest"] <= context.DIGEST_TARGET_TOKENS
    assert "Beacon 50 | place | approved" in assembled["digest"]
    assert "A lighthouse of the old realm." not in assembled["digest"]
    assert "APPROVED-CANON" not in assembled["digest"] and "APPROVED-PLAN" not in assembled["digest"]
    # (b) typed top-K
    assert len(assembled["retrieved"]) <= context.RETRIEVAL_TOP_K
    # (c) total
    assert manifest["total_tokens"] <= context.TOTAL_CAP_TOKENS
    # (d) no raw Q/A anywhere
    assert manifest["raw_qa_tokens"] == 0
    assert manifest["raw_qa_lines_dropped"] == 2
    assert "Which heir" not in json.dumps({k: v for k, v in assembled.items() if k != "manifest"}, default=str)
    # (e) the contract is injected
    assert assembled["context_contract"] == get_context_contract()
    assert manifest["contract_version"]


def test_context_inputs_maps_blocks_to_declared_keys():
    assembled = {
        "digest": "digest text",
        "retrieved": [{"name": "N", "type": "place", "status": "approved", "text": "body", "tokens": 3, "distance": 0.1, "ref": "r1"}],
        "chapter": "chapter text",
        "context_contract": "contract",
    }
    inputs = context.context_inputs(assembled)
    assert inputs == {
        "context_digest": "digest text",
        "retrieved_canon": [{"name": "N", "type": "place", "status": "approved", "text": "body"}],
        "manuscript_context": "chapter text",
        "context_contract": "contract",
    }
    # Empty blocks are omitted, not sent as empty strings/lists.
    assert context.context_inputs({"digest": "", "retrieved": [], "chapter": None, "context_contract": "contract"}) == {"context_contract": "contract"}
    assert context.context_inputs(assembled, include=("context_contract",)) == {"context_contract": "contract"}
