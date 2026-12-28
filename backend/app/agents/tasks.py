"""Agent task wrappers: compact-context runs (ADR-012/ADR-020).

Every novel-scoped task assembles its downstream context through
``app.services.context.build_context_manifest`` — a budgeted digest of
established facts, typed top-K canon bodies, the selected chapter excerpt and
the do-not-re-ask ``context_contract`` — instead of inlining full approved
artifact bodies (which could exceed the NFR-014 cap with a large canon). The
assembled manifest travels back to the worker under ``_input_manifest`` and is
persisted on ``AgentRun.input_manifest`` (§4.8.2).
"""

from __future__ import annotations

from typing import Any, Callable

from app.agents.prompts import get_prose_defaults
from app.agents.runner import run_agent
from app.services.context import build_context_manifest, context_inputs

# Key the worker reads the assembled context manifest off a task result. It is
# popped before ``AgentRun.result`` is persisted, so it never leaks into the
# structured output the UI reads.
INPUT_MANIFEST_KEY = "_input_manifest"

# The Novel columns the Creative Brief stage edits; they are exactly what
# ``brief_coach`` declares as ``current_brief_fields`` (prompts.json).
_BRIEF_FIELDS: tuple[str, ...] = ("title", "genre", "tone", "themes", "synopsis")

# Context blocks a task sends to the provider. ``brief_coach`` gets only the
# contract: its own declared inputs already carry the novel's brief fields, and
# duplicating them into a digest would waste budget (NFR-014).
_FULL_CONTEXT: tuple[str, ...] = ("digest", "retrieved", "chapter", "context_contract")
_CONTRACT_ONLY: tuple[str, ...] = ("context_contract",)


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


def _with_manifest(result: Any, assembled: dict[str, Any]) -> Any:
    """Return ``result`` with the assembled context manifest attached (§4.8.2)."""
    if not isinstance(result, dict):
        return result
    return {**result, INPUT_MANIFEST_KEY: assembled.get("manifest")}


def _contextual_run(
    agent_id: str,
    instruction: str,
    *,
    novel_id: int | None = None,
    mode: str | None = None,
    chapter_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    extra_inputs: dict[str, Any] | None = None,
    include: tuple[str, ...] = _FULL_CONTEXT,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    """Build the budgeted context, then run the agent with it as inputs.

    Inputs are exactly what ``prompts.json`` declares for the agent; the run's
    own instruction/selected text travel separately (they are bounded per
    NFR-007 and are not part of the assembled-context budget).
    """
    assembled = build_context_manifest(novel_id, agent_id, mode, chapter_id, instruction=instruction)
    inputs: dict[str, Any] = {"instruction": instruction}
    if extra_inputs:
        inputs.update({key: value for key, value in extra_inputs.items() if value})
    inputs.update(context_inputs(assembled, include=include))
    if novel_id is not None and chapter_id is not None:
        inputs["chapter_id"] = chapter_id
    return _with_manifest(
        run_agent(agent_id, inputs, invoke=invoke, mode=mode, prose_config=prose_config),
        assembled,
    )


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

    ADR-020 adds the ``context_contract`` input (do-not-re-ask established facts,
    flag conflicts); the coach does not get a digest of its own stage's fields —
    ``current_brief_fields`` already carries them.
    """
    prose = dict(get_prose_defaults() if prose_config is None else prose_config)
    return _contextual_run(
        "brief_coach",
        instruction,
        novel_id=novel_id,
        prose_config=prose,
        extra_inputs={**_brief_inputs(_novel_fields(novel_id)), "prose_config": prose},
        include=_CONTRACT_ONLY,
        invoke=invoke,
    )


def world_and_cast_builder(
    instruction: str,
    *,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    return _contextual_run(
        "world_and_cast_builder", instruction, novel_id=novel_id, prose_config=prose_config, invoke=invoke
    )


def story_architect(
    instruction: str,
    *,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    return _contextual_run(
        "story_architect", instruction, novel_id=novel_id, prose_config=prose_config, invoke=invoke
    )


def drafting_partner(
    instruction: str,
    *,
    selected_text: str | None = None,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    mode: str | None = None,
    chapter_id: int | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    return _contextual_run(
        "drafting_partner",
        instruction,
        novel_id=novel_id,
        mode=mode,
        chapter_id=chapter_id,
        prose_config=prose_config,
        extra_inputs={"selected_text": selected_text},
        invoke=invoke,
    )


def story_editor(
    instruction: str,
    *,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    mode: str | None = None,
    chapter_id: int | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    return _contextual_run(
        "story_editor",
        instruction,
        novel_id=novel_id,
        mode=mode,
        chapter_id=chapter_id,
        prose_config=prose_config,
        invoke=invoke,
    )


def publication_readiness_advisor(
    instruction: str,
    *,
    novel_id: int | None = None,
    prose_config: dict[str, Any] | None = None,
    invoke: Callable[[dict], dict] | None = None,
) -> dict:
    """Run the readiness advisor with the novel's assembled context (REQ-045).

    Stage 7 is a *downstream* stage like 2–6: the checklist it proposes has to
    account for the brief, the canon index and the plan slots the author already
    approved, and it must not re-ask what those establish (ADR-020). Passing only
    the instruction (the old wiring) meant the advisor saw an empty
    ``AgentRun.input_manifest`` and had nothing to check the package against
    (D-T066-3). ``_contextual_run`` gives it the same budgeted
    digest/retrieved/chapter/contract blocks as the other tasks and attaches the
    manifest the worker persists.

    No ``mode`` parameter: ``publication_preparation`` has no modes (§4.1), so
    the worker never forwards one and the manifest records ``mode: null``.
    """
    return _contextual_run(
        "publication_readiness_advisor",
        instruction,
        novel_id=novel_id,
        prose_config=prose_config,
        invoke=invoke,
    )
