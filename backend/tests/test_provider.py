from typing import List, get_origin

from app.agents.prompts import agent_ids, get_agent, get_prose_defaults
from app.agents.runner import build_system_prompt
from app.agents.provider import _build_output_model, _pydantic_type, default_invoke


def _assert_typed_schema(node, path, problems):
    """Collect every schema sub-node that is missing a concrete 'type'."""
    if not isinstance(node, dict):
        return
    if "type" not in node and "anyOf" not in node:
        problems.append(path)
    if isinstance(node.get("items"), dict):
        _assert_typed_schema(node["items"], path + ".items", problems)


def test_pydantic_type_helper_maps_types():
    assert _pydantic_type({"type": "string"}) is str
    assert _pydantic_type({"type": "integer"}) is int
    assert _pydantic_type({"type": "number"}) is float
    assert _pydantic_type({"type": "boolean"}) is bool
    assert _pydantic_type({"type": "object"}) is dict or get_origin(_pydantic_type({"type": "object"})) is dict
    assert _pydantic_type({"type": "array", "items": {"type": "string"}}) == List[str]
    assert _pydantic_type({"type": "array", "items": {"type": "object"}}) == List[dict]
    # Legacy plain string must degrade to str (never a typeless Any).
    assert _pydantic_type("just a description") is str


def test_built_model_has_type_on_every_property():
    """Regression: the AgentOutput model must serialise with 'type' on every field."""
    for agent_id in agent_ids():
        schema = get_agent(agent_id)["output_schema"]
        json_schema = _build_output_model(schema).model_json_schema()
        problems: list[str] = []
        for prop, node in json_schema["properties"].items():
            _assert_typed_schema(node, f"{agent_id}.{prop}", problems)
        assert not problems, f"properties missing 'type': {problems}"


def test_built_model_array_items_are_typed():
    """Array properties must carry a typed items schema (list of strings/objects)."""
    for agent_id in agent_ids():
        schema = get_agent(agent_id)["output_schema"]
        json_schema = _build_output_model(schema).model_json_schema()
        for prop, node in json_schema["properties"].items():
            if schema[prop]["type"] == "array":
                assert node["type"] == "array", f"{agent_id}.{prop} not array"
                assert "type" in node.get("items", {}), f"{agent_id}.{prop} array items missing type"


def test_default_invoke_composes_prompt():
    payload = {
        "system_prompt": build_system_prompt("drafting_partner", mode="draft", prose_config=get_prose_defaults()),
        "inputs": {"instruction": "write a scene"},
        "output_schema": {
            "options": {"type": "array", "items": {"type": "object"}, "description": "candidate texts"}
        },
    }
    captured = {}

    def fake(system_prompt, user_text, output_schema):
        captured.update(system_prompt=system_prompt, user_text=user_text, output_schema=output_schema)
        return {"result": {"ok": True}, "usage": {"tokens": 7}}

    out = default_invoke(payload, model=fake)
    assert out["result"] == {"ok": True}
    assert "Assist, don't author autonomously" in captured["system_prompt"]
    assert "CRAFT REQUIREMENTS" in captured["system_prompt"]
    assert "write a scene" in captured["user_text"]
    assert captured["output_schema"] == payload["output_schema"]


def test_default_invoke_returns_model_result():
    payload = {"system_prompt": "S", "inputs": {"x": 1}, "output_schema": {}}
    out = default_invoke(payload, model=lambda s, u, o: {"result": "done", "usage": {}})
    assert out == {"result": "done", "usage": {}}
