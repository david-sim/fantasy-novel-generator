from typing import List, get_args

import pytest
from pydantic import ValidationError

from app.agents.prompts import agent_ids, get_agent, get_prose_defaults
from app.agents.runner import build_system_prompt
from app.agents import provider
from app.agents.provider import (
    FREE_FORM_OBJECT,
    _build_output_model,
    _pydantic_type,
    default_invoke,
)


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
    # Object nodes stay dict-backed at validation time but carry the hygienic
    # ADR-011 JSON-schema override (additionalProperties:false).
    assert _pydantic_type({"type": "object"}) is FREE_FORM_OBJECT
    assert get_args(FREE_FORM_OBJECT)[0] is dict
    assert _pydantic_type({"type": "array", "items": {"type": "string"}}) == List[str]
    assert _pydantic_type({"type": "array", "items": {"type": "object"}}) == List[FREE_FORM_OBJECT]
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


def _walk_hygiene(node, path, problems):
    """ADR-011 lint: every emitted object node declares additionalProperties:false."""
    if not isinstance(node, dict):
        return
    if node.get("type") == "object" and node.get("additionalProperties") is not False:
        problems.append(path)
    if isinstance(node.get("items"), dict):
        _walk_hygiene(node["items"], path + ".items", problems)
    for prop, sub in (node.get("properties") or {}).items():
        _walk_hygiene(sub, f"{path}.{prop}", problems)


def test_emitted_schema_is_hygienic():
    """Root and every object node carry additionalProperties:false; no missing type."""
    for agent_id in agent_ids():
        schema = get_agent(agent_id)["output_schema"]
        json_schema = _build_output_model(schema).model_json_schema()
        assert json_schema["type"] == "object", f"{agent_id} root not an object"
        assert json_schema.get("additionalProperties") is False, f"{agent_id} root missing additionalProperties:false"
        problems: list[str] = []
        _walk_hygiene(json_schema, agent_id, problems)
        assert not problems, f"object nodes missing additionalProperties:false: {problems}"


def test_free_form_objects_stay_runtime_permissive():
    """additionalProperties:false is schema-hygiene only; parsing accepts any record."""
    model = _build_output_model({
        "options": {"type": "array", "items": {"type": "object"}, "description": "candidates"},
        "grid": {"type": "object", "description": "free-form"},
    })
    parsed = model.model_validate({"options": [{"text": "a", "nested": {"x": 1}}], "grid": {"any": ["thing"]}})
    assert parsed.model_dump() == {"options": [{"text": "a", "nested": {"x": 1}}], "grid": {"any": ["thing"]}}


def test_built_model_root_forbids_extra_keys():
    """ConfigDict(extra='forbid'): undeclared top-level keys fail validation."""
    model = _build_output_model({"summary": {"type": "string", "description": "d"}})
    assert model.model_validate({"summary": "ok"}).summary == "ok"
    with pytest.raises(ValidationError):
        model.model_validate({"summary": "ok", "surprise": 1})


class _FullFeaturedStructuredLLM:
    """Declares both include_usage and method (langchain-openai style)."""

    def __init__(self):
        self.calls = []

    def with_structured_output(self, schema, *, include_usage=False, method=None):
        self.calls.append({"include_usage": include_usage, "method": method})
        return self

    def invoke(self, messages):
        return {"ok": True}


class _NoUsageStructuredLLM:
    def __init__(self):
        self.calls = []

    def with_structured_output(self, schema, *, method=None):
        self.calls.append({"method": method})
        return self

    def invoke(self, messages):
        return {"ok": True}


class _NoMethodStructuredLLM:
    def __init__(self):
        self.calls = []

    def with_structured_output(self, schema, *, include_usage=False):
        self.calls.append({"include_usage": include_usage})
        return self

    def invoke(self, messages):
        return {"ok": True}


_SCHEMA = {"x": {"type": "string", "description": "d"}}


def test_structured_output_uses_function_calling(monkeypatch):
    """ADR-011: with_structured_output is invoked with method='function_calling'."""
    fake = _FullFeaturedStructuredLLM()
    monkeypatch.setattr(provider, "_build_llm", lambda: fake)
    out = provider._langchain_model("S", "U", _SCHEMA)
    assert fake.calls == [{"include_usage": True, "method": "function_calling"}]
    assert out["result"] == {"ok": True}


def test_structured_output_function_calling_without_usage_support(monkeypatch):
    """Without include_usage support the fallback path still requests function_calling."""
    fake = _NoUsageStructuredLLM()
    monkeypatch.setattr(provider, "_build_llm", lambda: fake)
    out = provider._langchain_model("S", "U", _SCHEMA)
    assert fake.calls == [{"method": "function_calling"}]
    assert out == {"result": {"ok": True}, "usage": {}}


def test_structured_output_falls_back_when_method_unsupported(monkeypatch):
    """Providers that do not declare 'method' are called without the kwarg (no crash)."""
    fake = _NoMethodStructuredLLM()
    monkeypatch.setattr(provider, "_build_llm", lambda: fake)
    out = provider._langchain_model("S", "U", _SCHEMA)
    assert fake.calls == [{"include_usage": True}]
    assert out["result"] == {"ok": True}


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
