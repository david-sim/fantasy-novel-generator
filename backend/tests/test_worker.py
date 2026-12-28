"""Unit tests for the RQ worker's ``run_agent_job`` persistence.

Regression tests for the double-nesting bug (T-044): ``run_agent_job`` used
to store the runner's ``{"result": <structured>, "usage": ...}`` wrapper as
``AgentRun.result``. The frontend normalizers read the structured fields at
the top level (``result.clarifying_questions``, ``result.enhanced_brief``,
``result.options``, ...), so every successful run appeared to have
"returned no questions or brief candidate".

T-063 adds the ADR-020 contract: the task's assembled compact-context manifest
travels back under ``tasks.INPUT_MANIFEST_KEY`` and is persisted on
``AgentRun.input_manifest`` (and never inside ``result``).

Uses the in-memory SQLite + monkeypatch harness pattern from
tests/test_usage.py and tests/test_stages_api.py: the worker module's
``engine`` global is patched to an isolated SQLite DB and the agent task
functions are monkeypatched on ``app.agents.tasks`` so no real LLM call or
Redis queue is touched.
"""

import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.worker as worker  # noqa: E402
from app.agents import tasks  # noqa: E402
from app.db.models import AgentRun, UsageLedgerEntry  # noqa: E402

OWNER = "worker-test-owner"
RUN_ID = "11111111-1111-1111-1111-111111111111"
NOVEL_ID = 42


@pytest.fixture
def db(monkeypatch):
    """Isolated in-memory SQLite with a queued AgentRun row, patched into
    app.worker so run_agent_job's DB writes land here."""
    engine = create_engine(
        "sqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    for table in (AgentRun.__table__, UsageLedgerEntry.__table__):
        table.create(engine)
    with Session(engine) as session:
        session.add(
            AgentRun(
                id=RUN_ID,
                owner_id=OWNER,
                novel_id=NOVEL_ID,
                agent_id="brief_coach",
                status="queued",
            )
        )
        session.commit()
    monkeypatch.setattr(worker, "engine", engine)
    return engine


def _fetch_run_and_entries(engine):
    with Session(engine) as session:
        run = session.get(AgentRun, RUN_ID)
        entries = session.scalars(select(UsageLedgerEntry)).all()
        return run, entries


def test_run_agent_job_records_the_assembled_input_manifest(db, monkeypatch):
    """ADR-020: the context manifest is persisted on the run, not in ``result``."""
    manifest = {
        "version": "1",
        "agent_id": "brief_coach",
        "novel_id": NOVEL_ID,
        "tokens": {"digest": 10, "retrieved": 0, "chapter": 0, "total": 10, "headroom": 15990},
        "total_tokens": 10,
        "cap_tokens": 16000,
        "degraded": False,
        "exclusion_note": None,
        "raw_qa_tokens": 0,
    }

    def fake_brief_coach(**kwargs):
        return {
            "result": {"clarifying_questions": ["q1"]},
            "usage": {"input_tokens": 3, "output_tokens": 2},
            tasks.INPUT_MANIFEST_KEY: manifest,
        }

    monkeypatch.setattr(tasks, "brief_coach", fake_brief_coach)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    run, _ = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    assert run.input_manifest == manifest
    # The reserved key is popped before persistence: the UI-facing result stays clean.
    assert run.result == {"clarifying_questions": ["q1"]}
    assert tasks.INPUT_MANIFEST_KEY not in run.result


def test_run_agent_job_tolerates_a_task_without_a_manifest(db, monkeypatch):
    """A task result carrying no ``_input_manifest`` persists cleanly: the column stays NULL."""
    monkeypatch.setattr(tasks, "publication_readiness_advisor", lambda **kwargs: {"result": {"checklist": []}, "usage": {}})

    worker.run_agent_job(RUN_ID, NOVEL_ID, "publication_readiness_advisor")

    run, _ = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    assert run.input_manifest is None


def test_run_agent_job_persists_an_assembled_manifest_from_the_real_task(db, monkeypatch):
    """End-to-end wiring: task → build_context_manifest → AgentRun.input_manifest.

    Only the provider call is stubbed (``tasks.run_agent``); the compact-context
    assembly, the manifest hand-off and the worker's persistence all run for real.
    """
    from app.db.models import (
        Artifact,
        ArtifactVersion,
        CanonRecord,
        Chapter,
        Character,
        Creature,
        Novel,
        WorkflowStage,
    )
    from app.services import context
    from app.services.versioning import snapshot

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
    monkeypatch.setattr("app.db.models.engine", engine)
    monkeypatch.setattr("app.services.artifacts.engine", engine)
    monkeypatch.setattr(context, "retrieve", lambda *args, **kwargs: [])

    with Session(engine) as session:
        brief_artifact = Artifact(owner_id=OWNER, novel_id=NOVEL_ID, kind="brief", current_version_number=0)
        session.add(brief_artifact)
        session.commit()
        version = snapshot(session, brief_artifact.id, '{"title": "The Drowned Court", "pov": "third limited"}', origin="agent")
        session.add(
            WorkflowStage(
                novel_id=NOVEL_ID,
                stage_type="creative_brief",
                position=0,
                status="approved",
                approved_version_id=version.id,
            )
        )
        session.add(Character(novel_id=NOVEL_ID, name="Ilya"))
        session.commit()

    seen = {}

    def fake_run_agent(agent_id, inputs, **kwargs):
        seen["agent_id"] = agent_id
        seen["inputs"] = inputs
        return {"result": {"records": []}, "usage": {"input_tokens": 4, "output_tokens": 2}}

    monkeypatch.setattr(tasks, "run_agent", fake_run_agent)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "world_and_cast_builder", instruction="propose the world")

    run, _ = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    assert run.result == {"records": []}
    # The task really did receive the compact context + contract.
    assert seen["agent_id"] == "world_and_cast_builder"
    assert "title: The Drowned Court" in seen["inputs"]["context_digest"]
    assert "Ilya | character | provisional" in seen["inputs"]["context_digest"]
    assert "context_contract" in seen["inputs"]
    # …and the worker persisted its manifest.
    manifest = run.input_manifest
    assert manifest["agent_id"] == "world_and_cast_builder"
    assert manifest["novel_id"] == NOVEL_ID
    assert manifest["artifacts"][0]["kind"] == "brief"
    assert manifest["tokens"]["digest"] == context.estimate_tokens(seen["inputs"]["context_digest"])
    assert manifest["raw_qa_tokens"] == 0
    assert tasks.INPUT_MANIFEST_KEY not in run.result


def test_run_agent_job_persists_the_advisors_assembled_manifest(db, monkeypatch):
    """D-T066-3 end-to-end: the advisor is novel-scoped, so its run carries a manifest.

    Mirrors the world/cast wiring test for stage 7: the worker forwards
    ``novel_id`` (signature-driven), the task assembles the compact context, and
    ``AgentRun.input_manifest`` is no longer NULL.
    """
    from app.db.models import (
        Artifact,
        ArtifactVersion,
        CanonRecord,
        Chapter,
        Character,
        Creature,
        Novel,
        WorkflowStage,
    )
    from app.services import context
    from app.services.versioning import snapshot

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
    monkeypatch.setattr("app.db.models.engine", engine)
    monkeypatch.setattr("app.services.artifacts.engine", engine)
    monkeypatch.setattr(context, "retrieve", lambda *args, **kwargs: [])

    with Session(engine) as session:
        plan = Artifact(owner_id=OWNER, novel_id=NOVEL_ID, kind="plan", current_version_number=0)
        session.add(plan)
        session.commit()
        version = snapshot(session, plan.id, "APPROVED-PLAN: 24 chapters", origin="agent")
        version_id = version.id
        session.add(
            WorkflowStage(
                novel_id=NOVEL_ID,
                stage_type="story_design",
                position=2,
                status="approved",
                approved_version_id=version.id,
            )
        )
        session.add(Chapter(novel_id=NOVEL_ID, chapter_number=1, title="The Crossing", pov="third_limited", tense="past", word_count_target=3000))
        session.commit()

    seen = {}

    def fake_run_agent(agent_id, inputs, **kwargs):
        seen["agent_id"] = agent_id
        seen["inputs"] = inputs
        return {"result": {"checklist": []}, "usage": {"input_tokens": 5, "output_tokens": 5}}

    monkeypatch.setattr(tasks, "run_agent", fake_run_agent)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "publication_readiness_advisor", instruction="what is still missing?")

    run, _ = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    assert seen["agent_id"] == "publication_readiness_advisor"
    # The worker forwarded novel_id, so the advisor saw the novel's own context.
    # (``novel_id`` itself is scoping, not a declared provider input.)
    assert "novel_id" not in seen["inputs"]
    assert "APPROVED-PLAN: 24 chapters" not in seen["inputs"]["context_digest"]  # bodies never inline
    assert "1 | The Crossing | third_limited | past | 3000" in seen["inputs"]["context_digest"]
    assert "do not re-ask" in seen["inputs"]["context_contract"].lower()
    manifest = run.input_manifest
    assert manifest["agent_id"] == "publication_readiness_advisor"
    assert manifest["novel_id"] == NOVEL_ID
    assert manifest["artifacts"][0]["kind"] == "plan"
    assert manifest["artifacts"][0]["version_id"] == version_id
    assert manifest["tokens"]["total"] <= manifest["cap_tokens"]
    assert tasks.INPUT_MANIFEST_KEY not in run.result


def test_run_agent_job_stores_structured_result_not_wrapper(db, monkeypatch):
    """Runner wrapper {"result": ..., "usage": ...} is unwrapped before it
    is persisted as AgentRun.result, and the usage goes to the ledger."""
    structured = {
        "clarifying_questions": ["q1"],
        "enhanced_brief": "A storm-born heir returns to a drowned court.",
    }
    calls = []

    def fake_brief_coach(**kwargs):
        calls.append(kwargs)
        return {
            "result": structured,
            "usage": {"input_tokens": 10, "output_tokens": 5},
        }

    monkeypatch.setattr(tasks, "brief_coach", fake_brief_coach)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    run, entries = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    # The fix: structured fields readable at the TOP level of result.
    assert run.result == structured
    assert run.result["clarifying_questions"] == ["q1"]
    assert "result" not in run.result and "usage" not in run.result
    # Usage is still extracted from the wrapper for the ledger.
    assert len(entries) == 1
    entry = entries[0]
    assert entry.owner_id == OWNER
    assert entry.run_id == RUN_ID
    assert entry.novel_id == NOVEL_ID
    assert entry.input_tokens == 10
    assert entry.output_tokens == 5
    # Task was invoked with the worker-built kwargs only.
    assert calls == [{"instruction": ""}]


def test_run_agent_job_falls_back_to_bare_dict(db, monkeypatch):
    """If a task already returns the bare structured dict (no wrapper),
    it is persisted as-is and a minimum-credit ledger entry is recorded."""
    structured = {"options": ["lean", "epic"]}
    monkeypatch.setattr(tasks, "brief_coach", lambda **kwargs: structured)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    run, entries = _fetch_run_and_entries(db)
    assert run.status == "succeeded"
    assert run.result == structured
    assert len(entries) == 1
    assert entries[0].input_tokens == 0
    assert entries[0].output_tokens == 0
    assert entries[0].credits == 1  # credits_for_tokens floor
