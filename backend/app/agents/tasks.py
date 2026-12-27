from __future__ import annotations

from typing import Any, Callable

from app.agents.retrieval import retrieve
from app.agents.runner import run_agent


def _retrieve_canon(novel_id: int, kinds: dict[str, str]) -> dict[str, Any]:
    if novel_id is None:
        return {}
    return {kind: retrieve(kind, query, novel_id) for kind, query in kinds.items()}


def brief_coach(instruction: str, *, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    return run_agent("brief_coach", {"instruction": instruction}, invoke=invoke, prose_config=prose_config)


def world_and_cast_builder(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "geography factions history", "magic": "magic rules limitations cost", "creature": "creature abilities ecology"})
    return run_agent("world_and_cast_builder", inputs, invoke=invoke, prose_config=prose_config)


def story_architect(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "locations factions", "character": "character arcs", "timeline": "history"})
    return run_agent("story_architect", inputs, invoke=invoke, prose_config=prose_config)


def drafting_partner(instruction: str, *, selected_text: str | None = None, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, mode: str | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if selected_text:
        inputs["selected_text"] = selected_text
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "setting geography", "magic": "magic rules", "creature": "creature abilities threat", "character": "character voice backstory", "timeline": "chronology"})
    return run_agent("drafting_partner", inputs, mode=mode, prose_config=prose_config, invoke=invoke)


def story_editor(instruction: str, *, novel_id: int | None = None, prose_config: dict[str, Any] | None = None, mode: str | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    inputs: dict[str, Any] = {"instruction": instruction}
    if novel_id is not None:
        inputs["retrieved_canon"] = _retrieve_canon(novel_id, {"world": "locations", "magic": "magic rules", "character": "characters", "timeline": "chronology"})
    return run_agent("story_editor", inputs, mode=mode, prose_config=prose_config, invoke=invoke)


def publication_readiness_advisor(instruction: str, *, prose_config: dict[str, Any] | None = None, invoke: Callable[[dict], dict] | None = None) -> dict:
    return run_agent("publication_readiness_advisor", {"instruction": instruction}, invoke=invoke, prose_config=prose_config)
