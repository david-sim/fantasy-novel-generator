from __future__ import annotations

import re
from typing import Any, Callable

from app.agents.prompts import get_agent, get_shared_rules, get_system_prompt

_TEMPLATE_RE = re.compile(r"\{([A-Za-z0-9_.]+)\}")


def render_template(template: str, context: dict[str, Any]) -> str:
    def resolve(key: str) -> str:
        value: Any = context
        for part in key.split("."):
            if isinstance(value, dict) and part in value:
                value = value[part]
            else:
                return "{" + key + "}"
        return str(value)

    return _TEMPLATE_RE.sub(lambda m: resolve(m.group(1)), template)


def build_system_prompt(agent_id: str, mode: str | None = None, prose_config: dict[str, Any] | None = None) -> str:
    rules = get_shared_rules()
    base = get_system_prompt(agent_id)
    parts = [base]
    if mode:
        parts.append(get_system_prompt(agent_id, mode))
    template = "\n\n".join(parts)
    if prose_config:
        template = render_template(template, prose_config)
    return "\n".join(rules) + "\n\n" + template


def build_run_manifest(agent_id: str, instruction: str, selected_text: str | None = None, retrieved_canon: dict[str, Any] | None = None, prose_config: dict[str, Any] | None = None, exclusions: list[str] | None = None) -> dict:
    """Per-call provider payload manifest (what the runner handed to the model).

    Not to be confused with the author-visible *assembled context* manifest of
    ADR-020 (`app.services.context.build_context_manifest`), which is persisted
    on ``AgentRun.input_manifest``.
    """
    manifest: dict[str, Any] = {"agent_id": agent_id, "instruction": instruction}
    if selected_text:
        manifest["selected_text"] = selected_text
    if retrieved_canon:
        manifest["retrieved_canon"] = retrieved_canon
    if prose_config:
        manifest["prose_config"] = prose_config
    if exclusions:
        manifest["exclusions"] = exclusions
    return manifest


def run_agent(agent_id: str, inputs: dict[str, Any], *, invoke: Callable[[dict], dict] | None = None, mode: str | None = None, prose_config: dict[str, Any] | None = None) -> dict:
    agent = get_agent(agent_id)
    system_prompt = build_system_prompt(agent_id, mode, prose_config)
    manifest = build_run_manifest(
        agent_id,
        instruction=str(inputs.get("instruction", "")),
        selected_text=inputs.get("selected_text"),
        retrieved_canon=inputs.get("retrieved_canon"),
        prose_config=prose_config,
        exclusions=inputs.get("exclusions"),
    )
    if invoke is None:
        invoke = _default_invoke
    return invoke({"system_prompt": system_prompt, "agent": agent, "inputs": inputs, "manifest": manifest, "mode": mode, "output_schema": agent["output_schema"]})


def _default_invoke(payload: dict) -> dict:
    from app.agents.provider import default_invoke

    return default_invoke(payload)
