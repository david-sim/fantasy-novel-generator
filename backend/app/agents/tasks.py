from __future__ import annotations

from typing import Any, Callable

from app.agents.prompts import get_prose_defaults
from app.agents.retrieval import retrieve
from app.agents.runner import run_agent
from app.services.artifacts import get_approved_artifact

# The Novel columns the Creative Brief stage edits; they are exactly what
# ``brief_coach`` declares as ``current_brief_fields`` (prompts.json).
_BRIEF_FIELDS: tuple[str, ...] = ("title", "genre", "tone", "themes", "synopsis")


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


def _clean_brief_fields(values: dict[str, Any]) -> dict[str, str]:
    """Trim the novel's brief fields and drop the ones with nothing in them.

    Declared order is preserved so ``current_brief_fields`` reads the same on
    every run; an omitted key means the author has not answered it yet.
    """
    cleaned: dict[str, str] = {}
    for name in _BRIEF_FIELDS:
        value = values.get(name)
        if value is None:
            continue
        text = (value if isinstance(value, str) else str(value)).strip()
        if text:
            cleaned[name] = text
    return cleaned


def _novel_fields(novel_id: int | None) -> dict[str, str]:
    """The novel's own brief fields as plain strings, empty/None values omitted.

    Values are read *inside* the session so the caller never touches a detached
    row, and lookups are best-effort like the other optional context: a missing
    novel, or an unreachable DB, degrades to ``{}`` rather than losing a run.
    """
    if not novel_id:
        return {}
    from sqlalchemy.exc import SQLAlchemyError
    from sqlalchemy.orm import Session

    from app.db.models import Novel, engine

    try:
        with Session(engine) as session:
            novel = session.get(Novel, novel_id)
            if novel is None:
                return {}
            row = {name: getattr(novel, name, None) for name in _BRIEF_FIELDS}
    except SQLAlchemyError:
        return {}
    return _clean_brief_fields(row)


def _brief_inputs(fields: dict[str, str]) -> dict[str, Any]:
    """Seed ``brief_coach``'s declared inputs from the novel's own fields.

    ``author_idea`` is the synopsis the author wrote; with no synopsis it falls
    back to title + genre so there is still a premise to react to. Only fields
    that actually have a value are reported, so the coach can tell "empty" from
    "answered". Returns ``{}`` when the novel carries nothing yet.
    """
    fields = _clean_brief_fields(fields)
    inputs: dict[str, Any] = {}
    idea = fields.get("synopsis")
    if not idea:
        idea = " — ".join(part for part in (fields.get("title"), fields.get("genre")) if part)
    if idea:
        inputs["author_idea"] = idea
    if fields:
        inputs["current_brief_fields"] = dict(fields)
    return inputs


def brief_coach(
    instruction: str,
    *,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    """Run the brief coach with the novel's own context, not only the instruction.

    ``prompts.json`` declares the inputs ``author_idea``, ``current_brief_fields``
    and ``instruction``, and the inputs dict is what the provider serialises into
    the model call (``provider.default_invoke``). Passing only the instruction
    forced the coach to interrogate the author for the title/genre/tone/themes
    and POV/tense/chapter-length they already have (T-059). The prose defaults
    travel in ``inputs`` as well as ``prose_config`` because the brief coach's
    system prompt carries no ``{pov}``-style placeholders to render.
    """
    prose = dict(get_prose_defaults() if prose_config is None else prose_config)
    inputs: dict[str, Any] = {"instruction": instruction}
    inputs.update(_brief_inputs(_novel_fields(novel_id)))
    inputs["prose_config"] = prose
    return run_agent("brief_coach", inputs, invoke=invoke, prose_config=prose)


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
