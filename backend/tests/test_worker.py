"""Unit tests for the RQ worker's ``run_agent_job`` result persistence.

Regression tests for the double-nesting bug (T-044): ``run_agent_job`` used
to store the runner's ``{"result": <structured>, "usage": ...}`` wrapper as
``AgentRun.result``. The frontend normalizers read the structured fields at
the top level (``result.clarifying_questions``, ``result.enhanced_brief``,
``result.options``, ...), so every successful run appeared to have
"returned no questions or brief candidate".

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
