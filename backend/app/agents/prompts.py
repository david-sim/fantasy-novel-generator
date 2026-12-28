import json
from functools import lru_cache
from pathlib import Path

PROMPTS_PATH = Path(__file__).with_name("prompts.json")

@lru_cache(maxsize=1)
def load_prompts() -> dict:
    with PROMPTS_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)

def get_shared_rules() -> list:
    return load_prompts()["shared_rules"]

def get_context_contract() -> str:
    """The versioned do-not-re-ask / flag-conflict contract text (ADR-020).

    Injected as the ``context_contract`` run input on every downstream run by
    ``app.services.context.build_context_manifest``. Returns an empty string
    when the prompts file predates the contract, so context assembly never
    fails on a missing key.
    """
    contract = load_prompts().get("context_contract")
    if isinstance(contract, dict):
        return str(contract.get("text") or "")
    return str(contract or "")

def get_context_contract_version() -> str:
    """Version stamp of ``context_contract`` ("" when absent)."""
    contract = load_prompts().get("context_contract")
    if isinstance(contract, dict):
        return str(contract.get("version") or "")
    return ""

def get_prose_defaults() -> dict:
    return load_prompts()["prose_defaults"]

def get_agent(agent_id: str) -> dict:
    agents = load_prompts()["agents"]
    if agent_id not in agents:
        raise KeyError(f"Unknown agent id: {agent_id}")
    return agents[agent_id]

def get_system_prompt(agent_id: str, mode: str | None = None) -> str:
    agent = get_agent(agent_id)
    if mode is not None:
        mode_prompts = agent.get("mode_prompts") or {}
        if mode not in mode_prompts:
            raise KeyError(f"Unknown mode '{mode}' for agent '{agent_id}'.")
        return mode_prompts[mode]
    prompt = agent.get("system_prompt")
    if not prompt:
        raise KeyError(f"Agent '{agent_id}' has no system_prompt.")
    return prompt

def agent_ids() -> list:
    return list(load_prompts()["agents"].keys())
