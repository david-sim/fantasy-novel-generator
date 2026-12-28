from __future__ import annotations

from typing import Any, Callable

from app.agents.retrieval import retrieve
from app.agents.runner import run_agent
from app.services.artifacts import get_approved_artifact


def _retrieve_canon(novel_id: int, kinds: dict[str, str]) -> dict[str, Any]:
    if novel_id is None:
        return {}
    return {kind: retrieve(kind, query, novel_id) for kind, query in kinds.items()}


def _approved_context(novel_id: int | None, fields: dict[str, str]) -> dict[str, str]:
    """Resolve approved-artifact inputs (ADR-012 / ARCH §4.5).

    ``fields`` maps the agent-declared input name (e.g. ``approved_brief``) to
    the artifact kind persisted on Accept (e.g. ``brief``). Missing/empty
    artifacts are simply omitted; the content is supplied as untrusted data.
    """
    if novel_id is None:
        return {}
    resolved: dict[str, str] = {}
    for field, kind in fields.items():
        content = get_approved_artifact(novel_id, kind)
        if content:
            resolved[field] = content
    return resolved


def _chapter_content(novel_id: int | None, chapter_id: int | None) -> str | None:
    """Existing manuscript of one chapter slot (§4.7.4 per-chapter scoping).

    Novel-scoped lookup (a foreign ``chapter_id`` can never leak another
    novel's text); missing chapters or DB hiccups degrade to ``None`` so a
    run is never lost to optional context.
    """
    if not novel_id or not chapter_id:
        return None
    from sqlalchemy import select
    from sqlalchemy.exc import SQLAlchemyError
    from sqlalchemy.orm import Session

    from app.db.models import Chapter, engine

    try:
        with Session(engine) as session:
            row = session.scalar(
                select(Chapter).where(Chapter.id == chapter_id, Chapter.novel_id == novel_id)
            )
            return row.content if row is not None and row.content else None
    except SQLAlchemyError:
        return None


def brief_coach(instruction: str, *, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    return run_agent("brief_coach", {"instruction": instruction}, invoke=invoke, prose_config=prose_config)


def world_and_cast_builder(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "geography factions history", "magic": "magic rules limitations cost", "creature": "creature abilities ecology"})
        inputs.update(_approved_context(novel_id, {"approved_brief": "brief"}))
    return run_agent("world_and_cast_builder", inputs, invoke=invoke, prose_config=prose_config)


def story_architect(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "locations factions", "character": "character arcs", "timeline": "history"})
        inputs.update(_approved_context(novel_id, {"approved_brief": "brief", "approved_canon": "canon"}))
    return run_agent("story_architect", inputs, invoke=invoke, prose_config=prose_config)


def drafting_partner(instruction: str, *, selected_text: str | None = None, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, mode: str | None = None, chapter_id: int | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if selected_text:
        inputs["selected_text"] = selected_text
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "setting geography", "magic": "magic rules", "creature": "creature abilities threat", "character": "character voice backstory", "timeline": "chronology"})
        inputs.update(_approved_context(novel_id, {"approved_brief": "brief", "approved_canon": "canon", "approved_plan": "plan"}))
        chapter_content = _chapter_content(novel_id, chapter_id)
        if chapter_content is not None:
            inputs["manuscript_context"] = chapter_content
        if chapter_id is not None:
            inputs["chapter_id"] = chapter_id
    return run_agent("drafting_partner", inputs, mode=mode, prose_config=prose_config, invoke=invoke)


def story_editor(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, mode: str | None = None, chapter_id: int | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "locations", "magic": "magic rules", "character": "characters", "timeline": "chronology"})
        inputs.update(_approved_context(novel_id, {"approved_brief": "brief", "approved_canon": "canon", "approved_plan": "plan"}))
        chapter_content = _chapter_content(novel_id, chapter_id)
        if chapter_content is not None:
            inputs["manuscript_context"] = chapter_content
        if chapter_id is not None:
            inputs["chapter_id"] = chapter_id
    return run_agent("story_editor", inputs, mode=mode, prose_config=prose_config, invoke=invoke)


def publication_readiness_advisor(instruction: str, *, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    return run_agent("publication_readiness_advisor", {"instruction": instruction}, invoke=invoke, prose_config=prose_config)
