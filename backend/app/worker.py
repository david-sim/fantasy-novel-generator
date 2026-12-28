"""
RQ worker entrypoint for NovelEngine's async agent jobs.

Runs as a separate, always-on process alongside the FastAPI API in
production (e.g. a second Render/Fly.io service built from the same image):

    cd backend && python -m app.worker

Equivalently, the RQ CLI can be pointed at the same queue:

    cd backend && rq worker novel-generation --url $REDIS_URL

Generation runs through the stage-based flow: the agent-runs API
(``app.api.agent_runs``) enqueues ``run_agent_job`` here and progress is
tracked via ``AgentRun`` rows. (The legacy autonomous ``run_generation_job``
/ ``execute_graph`` pipeline was retired in SEC-01.)

This module must stay import-safe (no network calls at import time) so it
can double as a CI smoke test via ``python -c "import app.worker"`` — Redis
connections are lazy and are not opened until a job actually runs.
"""

from __future__ import annotations

import logging
import os

from rq import Worker
from sqlalchemy.orm import Session

from app.core.queue import get_queue, get_redis_connection
from app.db.models import AgentRun, engine

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


def _update_agent_run(run_id: str, **fields: object) -> None:
    with Session(engine) as session:
        with session.begin():
            run = session.get(AgentRun, run_id)
            if run is None:
                return
            for key, value in fields.items():
                setattr(run, key, value)


def run_agent_job(run_id: str, novel_id: int, agent_id: str, mode: str | None = None, instruction: str = "", selected_text: str | None = None, chapter_id: int | None = None) -> None:
    import inspect

    from app.agents import tasks
    from app.agents.prompts import get_prose_defaults
    from app.services.usage import can_spend, credits_for_tokens, record_usage

    _update_agent_run(run_id, status="running")
    try:
        fn = getattr(tasks, agent_id, None)
        if fn is None:
            raise ValueError(f"Unknown agent '{agent_id}'.")
        params = inspect.signature(fn).parameters
        kwargs: dict = {"instruction": instruction}
        if "selected_text" in params and selected_text:
            kwargs["selected_text"] = selected_text
        if "mode" in params and mode:
            kwargs["mode"] = mode
        # Signature-driven: every task declaring ``novel_id`` (including
        # ``brief_coach``, which seeds author_idea/current_brief_fields from the
        # novel) receives it so the agent sees the novel's own context.
        if "novel_id" in params and novel_id:
            kwargs["novel_id"] = novel_id
        # §4.7.4: per-chapter draft/review scoping (chapter-aware tasks only).
        if "chapter_id" in params and chapter_id:
            kwargs["chapter_id"] = chapter_id
        if "prose_config" in params:
            kwargs["prose_config"] = get_prose_defaults()
        allowance = int(os.getenv("AGENT_ALLOWANCE_CREDITS", "1000"))
        with Session(engine) as session:
            run = session.get(AgentRun, run_id)
            owner_id = run.owner_id if run is not None else None
            # Budget is enforced before the model is invoked (SEC-02).
            if owner_id is not None and not can_spend(session, owner_id, allowance, 1):
                run.status = "failed"
                run.error_message = "AI allowance exceeded."
                session.commit()
                logger.warning(
                    "Agent run %s rejected: AI allowance exceeded (owner=%s, allowance=%s credits).",
                    run_id,
                    owner_id,
                    allowance,
                )
                return
        result = fn(**kwargs)
        # ADR-020 (§4.8.2): the task returns the assembled compact-context
        # manifest under a reserved key. Pop it before persisting so the
        # structured output stays clean, and store it on the run for
        # GET /api/agent-runs/{id} to surface (REQ-026 context metadata).
        input_manifest = result.pop(tasks.INPUT_MANIFEST_KEY, None) if isinstance(result, dict) else None
        # The runner/provider contract returns {"result": <structured>,
        # "usage": <usage>}. Persist the inner structured output so the API
        # and frontend normalizers can read fields (clarifying_questions,
        # enhanced_brief, options, ...) at the top level of AgentRun.result.
        structured = result.get("result", result) if isinstance(result, dict) else result
        _update_agent_run(run_id, status="succeeded", result=structured, input_manifest=input_manifest)
        usage = result.get("usage", {}) if isinstance(result, dict) else {}
        input_tokens = int(usage.get("input_tokens") or 0)
        output_tokens = int(usage.get("output_tokens") or 0)
        credits = credits_for_tokens(input_tokens, output_tokens)
        with Session(engine) as session:
            run = session.get(AgentRun, run_id)
            record_usage(
                session,
                owner_id=run.owner_id,
                novel_id=novel_id,
                run_id=run_id,
                provider=os.getenv("LLM_PROVIDER", "openai"),
                model=os.getenv("LLM_MODEL", "gpt-4o"),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                credits=credits,
            )
    except Exception as exc:  # noqa: BLE001
        _update_agent_run(run_id, status="failed", error_message=str(exc))
        raise


def main() -> None:
    """Block and process jobs from the generation queue. Entry point for `python -m app.worker`."""
    logger.info("Starting NovelEngine RQ worker…")
    worker = Worker([get_queue()], connection=get_redis_connection())
    worker.work()


if __name__ == "__main__":
    main()
