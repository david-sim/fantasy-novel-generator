"""NFR-015(b) fault-injection tests for ``app.worker.run_agent_job`` (T-067 / D-T066-1).

T-066 found that the degraded/failure half of the agent contract was never
exercised: nothing proved that a timing-out, rate-limited, 5xx-ing or
malformed-outputting provider leaves an ``AgentRun`` in a *retryable* ``failed``
state without touching accepted data and without charging the author.

Every test here drives the real ``run_agent_job`` against an isolated in-memory
SQLite schema and injects a fault at one of the two boundaries:

* ``app.agents.tasks.<agent>`` raises — the task/provider boundary the worker
  dispatches through (``worker.py:95``), and
* ``app.agents.provider.default_invoke`` raises — the same faults one layer
  deeper, through the *unstubbed* task → runner → provider chain.

Invariants asserted for each fault:

1. the run reaches ``status == "failed"`` with the exception text in
   ``error_message`` and **no** ``result``/``input_manifest`` (so the UI offers a
   retry instead of an empty candidate), and the exception still propagates to
   RQ (``worker.py:124-126``) so the job is marked failed and re-runnable;
2. no ``ArtifactVersion`` is created or mutated and no stage flag/pin moves —
   a failed run cannot write accepted content (REQ-009/REQ-048);
3. the ledger records **nothing** for the failed attempt, and retrying that same
   run charges exactly one entry (REQ-021/REQ-026: no duplicate charge).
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
from app.db.models import (  # noqa: E402
    AgentRun,
    Artifact,
    ArtifactVersion,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    UsageLedgerEntry,
    WorkflowStage,
)
from app.services.versioning import snapshot  # noqa: E402

OWNER = "worker-failure-owner"
RUN_ID = "22222222-2222-2222-2222-222222222222"
NOVEL_ID = 42
ACCEPTED_BRIEF = '{"title": "The Drowned Court", "pov": "third limited"}'


@pytest.fixture
def db(monkeypatch):
    """One SQLite schema shared by the worker, the agent tasks and the artifact reads.

    All three engine bindings are patched (``app.worker``, ``app.db.models``,
    ``app.services.artifacts``) so a fault inside context assembly, the provider
    call or the ledger write is visible in the same tables the assertions read.
    """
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
        AgentRun.__table__,
        UsageLedgerEntry.__table__,
    ):
        table.create(engine)
    monkeypatch.setattr(worker, "engine", engine)
    monkeypatch.setattr("app.db.models.engine", engine)
    monkeypatch.setattr("app.services.artifacts.engine", engine)
    # Canon retrieval is optional context; no test here may reach ChromaDB.
    monkeypatch.setattr("app.services.context.retrieve", lambda *args, **kwargs: [])

    with Session(engine) as session:
        session.add(Novel(id=NOVEL_ID, owner_id=OWNER, title="The Drowned Court", genre="epic fantasy"))
        brief = Artifact(owner_id=OWNER, novel_id=NOVEL_ID, kind="brief", current_version_number=0)
        session.add(brief)
        session.commit()
        # An accepted, approved brief: exactly the row a bad run must not touch.
        accepted = snapshot(session, brief.id, ACCEPTED_BRIEF, origin="agent", approval_status="approved")
        session.add(
            WorkflowStage(
                novel_id=NOVEL_ID,
                stage_type="creative_brief",
                position=0,
                status="approved",
                approved_version_id=accepted.id,
            )
        )
        session.add(WorkflowStage(novel_id=NOVEL_ID, stage_type="world_and_cast", position=1, status="approved"))
        session.add(Character(novel_id=NOVEL_ID, name="Ilya"))
        session.add(
            AgentRun(id=RUN_ID, owner_id=OWNER, novel_id=NOVEL_ID, agent_id="brief_coach", status="queued")
        )
        session.commit()
    return engine


def _state(engine):
    """Everything a failed run must leave alone, in one comparable snapshot."""
    with Session(engine) as session:
        run = session.get(AgentRun, RUN_ID)
        return {
            "run": (run.status, run.result, run.error_message, run.input_manifest),
            "versions": [
                (v.id, v.version_number, v.content, v.origin, v.approval_status, dict(v.source_context or {}), v.change_summary)
                for v in session.scalars(select(ArtifactVersion).order_by(ArtifactVersion.id))
            ],
            "artifacts": [(a.id, a.current_version_number) for a in session.scalars(select(Artifact).order_by(Artifact.id))],
            "stages": [
                (s.stage_type, s.status, s.approved_version_id)
                for s in session.scalars(select(WorkflowStage).order_by(WorkflowStage.position))
            ],
            "entries": [
                (e.id, e.run_id, e.input_tokens, e.output_tokens, e.credits)
                for e in session.scalars(select(UsageLedgerEntry).order_by(UsageLedgerEntry.id))
            ],
        }


def _validation_error():
    """A real ``pydantic.ValidationError`` — what ``with_structured_output`` raises
    when the model returns JSON that does not fit the agent's output schema."""
    from pydantic import BaseModel, ValidationError

    class _BriefOut(BaseModel):
        clarifying_questions: list

    try:
        _BriefOut.model_validate({"clarifying_questions": "not-a-list"})
    except ValidationError as exc:
        return exc
    raise AssertionError("pydantic accepted a malformed payload")


# Each fault is a factory so every test gets a fresh exception instance.
FAULTS = {
    "timeout": lambda: TimeoutError("Request timed out after 120s"),
    "http_429": lambda: RuntimeError("Error code: 429 - {'error': {'message': 'Rate limit reached for gpt-4o'}}"),
    "http_5xx": lambda: RuntimeError("Error code: 503 - Service Unavailable"),
    "malformed_output": _validation_error,
}


@pytest.mark.parametrize("fault", sorted(FAULTS))
def test_task_fault_marks_the_run_failed_and_charges_nothing(db, monkeypatch, fault):
    """``fn(**kwargs)`` raises → status=failed, error kept, nothing written or charged."""
    boom = FAULTS[fault]()
    calls = []

    def raising_task(**kwargs):
        calls.append(kwargs)
        raise boom

    monkeypatch.setattr(tasks, "brief_coach", raising_task)
    before = _state(db)

    # The worker re-raises so RQ records the job as failed and it stays retryable.
    with pytest.raises(type(boom)):
        worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach", instruction="sharpen the premise")

    after = _state(db)
    status, result, error_message, input_manifest = after["run"]
    assert status == "failed"  # not "succeeded", not stuck on "running"
    assert error_message == str(boom)
    # No partial candidate and no manifest leak: the UI shows an error + Retry.
    assert result is None
    assert input_manifest is None
    assert calls == [{"instruction": "sharpen the premise"}]
    # A failed attempt is never charged (usage is recorded on the success path only).
    assert after["entries"] == []
    # Accepted data is untouched: same rows, same content, same pins and flags.
    assert after["versions"] == before["versions"]
    assert after["artifacts"] == before["artifacts"]
    assert after["stages"] == before["stages"]


@pytest.mark.parametrize("fault", ["timeout", "http_429", "http_5xx", "malformed_output"])
def test_provider_fault_failures_the_real_task_and_leaves_accepted_artifacts(db, monkeypatch, fault):
    """Same faults one layer deeper: task → runner → provider, nothing stubbed but the wire.

    This is the path a live ``world_and_cast_builder`` run takes; the accepted
    ``ArtifactVersion`` (and the stage that pins it) must survive it byte-for-byte.
    """
    boom = FAULTS[fault]()

    def raising_invoke(payload):
        raise boom

    monkeypatch.setattr("app.agents.provider.default_invoke", raising_invoke)
    before = _state(db)

    with pytest.raises(type(boom)):
        worker.run_agent_job(RUN_ID, NOVEL_ID, "world_and_cast_builder", instruction="propose the world")

    after = _state(db)
    status, result, error_message, _manifest = after["run"]
    assert status == "failed"
    assert error_message == str(boom)
    assert result is None
    # The accepted brief version is neither rewritten nor supplemented.
    assert after["versions"] == before["versions"]
    assert [content for _id, _num, content, *_rest in after["versions"]] == [ACCEPTED_BRIEF]
    assert after["artifacts"] == before["artifacts"]
    assert after["stages"] == before["stages"]
    assert after["entries"] == []


def test_failed_run_can_be_retried_and_charges_exactly_once(db, monkeypatch):
    """REQ-021/026: a retry of the *same* run pays for the one call that succeeded."""
    boom = FAULTS["http_429"]()

    def raising_task(**kwargs):
        raise boom

    monkeypatch.setattr(tasks, "brief_coach", raising_task)
    with pytest.raises(RuntimeError):
        worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach", instruction="sharpen the premise")
    assert _state(db)["run"][0] == "failed"
    assert _state(db)["entries"] == []

    # The author hits Retry: RQ enqueues the same run_id again and it succeeds.
    structured = {"clarifying_questions": ["Who inherits the drowned court?"]}

    def working_task(**kwargs):
        return {"result": structured, "usage": {"input_tokens": 1200, "output_tokens": 800}}

    monkeypatch.setattr(tasks, "brief_coach", working_task)
    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach", instruction="sharpen the premise")

    after = _state(db)
    status, result, error_message, _manifest = after["run"]
    assert status == "succeeded"
    assert result == structured
    assert error_message == str(boom)  # the failure stays on the row as history
    # Exactly one charge for the retried run — the failed attempt billed nothing.
    entries = after["entries"]
    assert len(entries) == 1
    _id, run_id, input_tokens, output_tokens, credits = entries[0]
    assert run_id == RUN_ID
    assert (input_tokens, output_tokens) == (1200, 800)
    assert credits == 2  # one credit per 1k tokens


def test_repeated_faults_still_charge_nothing_until_a_run_succeeds(db, monkeypatch):
    """Several failed attempts in a row cannot accumulate charges or versions."""
    boom = FAULTS["timeout"]()

    def always_timeout(**kwargs):
        raise boom

    monkeypatch.setattr(tasks, "brief_coach", always_timeout)
    before = _state(db)

    for _attempt in range(3):
        with pytest.raises(TimeoutError):
            worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    after = _state(db)
    assert after["run"][0] == "failed"
    assert after["entries"] == []
    assert after["versions"] == before["versions"]
    assert after["artifacts"] == before["artifacts"]


def test_unknown_agent_id_fails_the_run_without_side_effects(db):
    """A bad dispatch is a failure like any other: never a silent success."""
    before = _state(db)

    with pytest.raises(ValueError, match="Unknown agent"):
        worker.run_agent_job(RUN_ID, NOVEL_ID, "no_such_agent", instruction="x")

    after = _state(db)
    status, result, error_message, _manifest = after["run"]
    assert status == "failed"
    assert "Unknown agent 'no_such_agent'." in error_message
    assert result is None
    assert after["entries"] == []
    assert after["versions"] == before["versions"]


def test_allowance_exhausted_fails_before_the_provider_runs(db, monkeypatch):
    """SEC-02 budget rejection is a failed, uncharged, provider-free run."""
    monkeypatch.setenv("AGENT_ALLOWANCE_CREDITS", "0")
    calls = []
    monkeypatch.setattr(tasks, "brief_coach", lambda **kwargs: calls.append(kwargs) or {"result": {}, "usage": {}})
    before = _state(db)

    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    after = _state(db)
    status, result, error_message, _manifest = after["run"]
    assert status == "failed"
    assert error_message == "AI allowance exceeded."
    assert result is None
    assert calls == []
    assert after["entries"] == []
    assert after["versions"] == before["versions"]


def test_a_succeeded_run_still_charges_once_per_call(db, monkeypatch):
    """Control for the retry test: two *successful* deliveries bill twice.

    The worker bills per call it actually made, so the single-entry guarantee in
    :func:`test_failed_run_can_be_retried_and_charges_exactly_once` comes from the
    failure path recording nothing — not from a per-run dedupe that would silently
    drop a genuinely repeated charge.
    """

    def working_task(**kwargs):
        return {"result": {"clarifying_questions": []}, "usage": {"input_tokens": 400, "output_tokens": 100}}

    monkeypatch.setattr(tasks, "brief_coach", working_task)
    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")
    worker.run_agent_job(RUN_ID, NOVEL_ID, "brief_coach")

    entries = _state(db)["entries"]
    assert len(entries) == 2
    assert [run_id for _id, run_id, *_rest in entries] == [RUN_ID, RUN_ID]
