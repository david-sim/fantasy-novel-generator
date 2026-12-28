from __future__ import annotations

import inspect
import json
import os
from typing import Annotated, Any, Callable, Dict, List

from pydantic import WithJsonSchema

_USAGE_ALIASES = {
    "input_tokens": ("input_tokens", "prompt_tokens"),
    "output_tokens": ("output_tokens", "completion_tokens"),
}


def _first_value(source: Any, names: tuple[str, ...]) -> Any:
    """First non-null value for ``names`` on a mapping or object (best-effort)."""
    for name in names:
        try:
            value = source.get(name) if isinstance(source, dict) else getattr(source, name, None)
        except (AttributeError, KeyError, TypeError):
            continue
        if value is not None:
            return value
    return None


def _raw_usage(message: Any) -> Any:
    """Locate a token-usage payload on a LangChain response (or its dict wrapper)."""
    if isinstance(message, dict):
        if any(key in message for key in ("input_tokens", "prompt_tokens", "output_tokens", "completion_tokens")):
            return message
        for key in ("usage", "token_usage", "response_metadata", "usage_metadata"):
            nested = message.get(key)
            if nested:
                found = _raw_usage(nested)
                if found:
                    return found
        nested = message.get("output") or message.get("raw")
        return _raw_usage(nested) if nested is not None else None
    try:
        source = getattr(message, "usage_metadata", None)
        if source:
            return source
        metadata = getattr(message, "response_metadata", None)
        if isinstance(metadata, dict):
            return metadata.get("token_usage")
    except (AttributeError, KeyError, TypeError):
        return None
    return None


def _extract_usage(message: Any) -> dict:
    """Token counts from a model response: ``{"input_tokens": n, "output_tokens": m}``.

    Reads ``usage_metadata`` first (LangChain v1) and falls back to
    ``response_metadata["token_usage"]`` (OpenAI-style payload). Never raises:
    usage accounting is informational and must not break a model call.
    """
    try:
        source = _raw_usage(message)
        if not source:
            return {}
        usage: dict[str, int] = {}
        for key, aliases in _USAGE_ALIASES.items():
            value = _first_value(source, aliases)
            if value is not None:
                usage[key] = int(value)
        return usage
    except Exception:  # noqa: BLE001 - best-effort, never raise
        return {}


def _structured_result(payload: Any) -> Any:
    """Normalise structured output into a plain dict/JSON value."""
    try:
        if isinstance(payload, dict) and "output" in payload:
            payload = payload["output"]
        dump = getattr(payload, "model_dump", None)
        if callable(dump):
            return dump()
    except Exception:  # noqa: BLE001 - best-effort, never raise
        pass
    return payload


def _supports_include_usage(llm: Any) -> bool:
    """Whether this provider's ``with_structured_output`` accepts ``include_usage``."""
    try:
        return "include_usage" in inspect.signature(llm.with_structured_output).parameters
    except (TypeError, ValueError):
        return False


_SCALAR_PYDANTIC_TYPES: Dict[str, type] = {
    "string": str,
    "integer": int,
    "number": float,
    "boolean": bool,
}

# ADR-011 (docs/ARCHITECTURE.md §6.1): structured output is invoked through the
# relaxed, non-strict function-calling path instead of OpenAI's strict
# ``response_format`` JSON-schema mode, whose "every property required" rule is
# incompatible with optional creative sub-fields (recurring HTTP 400s).
_STRUCTURED_OUTPUT_METHOD = "function_calling"

# ADR-011 hygiene: free-form object nodes stay plain ``dict`` at validation
# time (the tolerant frontend normalizers are the compatibility layer), but the
# *emitted* JSON Schema serialises them as
# ``{"type": "object", "additionalProperties": false}`` with no required
# sub-properties, so the schema stays valid for a future strict-mode re-enable
# without over-constraining the payload shape.
FREE_FORM_OBJECT = Annotated[
    dict,
    WithJsonSchema({"type": "object", "additionalProperties": False}),
]


def _pydantic_type(node: Any) -> Any:
    """Map one JSON-Schema node to a concrete pydantic annotation.

    Guarantees the generated schema always carries a ``type``: a bare ``Any``
    serialises to ``{}`` (no type), which providers reject with HTTP 400.
    Unknown/legacy shapes degrade to a free-form object (or ``str`` for a
    plain description string) rather than ``Any`` so the emitted schema stays
    valid and hygienic (ADR-011).
    """
    if isinstance(node, dict):
        kind = node.get("type")
        if kind in _SCALAR_PYDANTIC_TYPES:
            return _SCALAR_PYDANTIC_TYPES[kind]
        if kind == "array":
            return List[_pydantic_type(node.get("items") or {"type": "object"})]
        if kind == "object":
            return FREE_FORM_OBJECT
    elif isinstance(node, str):
        # Legacy: a plain description string carried no type; treat it as text.
        return str
    return FREE_FORM_OBJECT


def _field_description(node: Any) -> str:
    """Description for a schema node (also accepts a legacy plain-string node)."""
    if isinstance(node, dict):
        return str(node.get("description", ""))
    if isinstance(node, str):
        return node
    return ""


def _build_output_model(output_schema: dict) -> Any:
    """Create the ``AgentOutput`` pydantic model from a typed ``output_schema``.

    Each field is annotated with a concrete type derived from its schema node,
    so every generated JSON-Schema property carries a ``type`` (never an empty
    schema). The root model is built with ``ConfigDict(extra="forbid")`` so the
    serialised schema declares ``additionalProperties: false`` (ADR-011
    hygiene); nested free-form objects stay permissive at validation time.
    Raises on an empty schema — callers guard for that first.
    """
    from pydantic import BaseModel, ConfigDict, Field, create_model

    class _AgentOutputBase(BaseModel):
        # extra="forbid" -> root schema emits "additionalProperties": false.
        model_config = ConfigDict(extra="forbid")

    fields = {
        name: (_pydantic_type(node), Field(description=_field_description(node)))
        for name, node in output_schema.items()
    }
    return create_model("AgentOutput", __base__=_AgentOutputBase, **fields)


def _supports_method_kwarg(llm: Any) -> bool:
    """Whether this provider's ``with_structured_output`` accepts ``method``."""
    try:
        return "method" in inspect.signature(llm.with_structured_output).parameters
    except (TypeError, ValueError):
        return False


def _structured_chain(llm: Any, output_model: Any, **kwargs: Any) -> Any:
    """Build a structured-output runnable using relaxed function calling.

    ADR-011: pass ``method="function_calling"`` so providers use the
    non-strict tool/function-calling path instead of the strict
    ``response_format`` JSON-schema mode (which 400s on the creative-field
    schemas). A provider whose ``with_structured_output`` does not accept the
    ``method`` keyword falls back to its default path.
    """
    if _supports_method_kwarg(llm):
        return llm.with_structured_output(output_model, method=_STRUCTURED_OUTPUT_METHOD, **kwargs)
    return llm.with_structured_output(output_model, **kwargs)


def _build_llm() -> Any:
    from dotenv import load_dotenv

    load_dotenv()
    provider = os.getenv("LLM_PROVIDER", "openai").lower()
    model = os.getenv("LLM_MODEL", "gpt-4o")
    temperature = float(os.getenv("LLM_TEMPERATURE", "0.85"))
    if provider == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(model=model, temperature=temperature)
    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(model=model, temperature=temperature)
    if provider == "google":
        from langchain_google_genai import ChatGoogleGenerativeAI

        return ChatGoogleGenerativeAI(model=model, temperature=temperature)
    raise ValueError(f"Unsupported LLM_PROVIDER '{provider}'.")


def _langchain_model(system_prompt: str, user_text: str, output_schema: dict) -> dict:
    llm = _build_llm()
    if output_schema:
        Output = _build_output_model(output_schema)
        messages = [("system", system_prompt), ("human", user_text)]
        chain: Any = None
        if _supports_include_usage(llm):
            try:
                chain = _structured_chain(llm, Output, include_usage=True)
            except TypeError:  # provider rejects the kwarg despite advertising it
                chain = None
        if chain is None:
            # No usage reporting on the structured path: fall back, usage stays empty.
            result = _structured_chain(llm, Output).invoke(messages)
            return {"result": _structured_result(result), "usage": {}}
        payload = chain.invoke(messages)
        return {"result": _structured_result(payload), "usage": _extract_usage(payload)}
    from langchain_core.messages import HumanMessage, SystemMessage

    result = llm.invoke([SystemMessage(content=system_prompt), HumanMessage(content=user_text)])
    return {"result": result.content, "usage": _extract_usage(result)}


def default_invoke(payload: dict, *, model: Callable[[str, str, dict], dict] | None = None) -> dict:
    system_prompt = payload["system_prompt"]
    inputs = payload.get("inputs", {})
    output_schema = payload.get("output_schema", {})
    user_text = json.dumps(inputs, ensure_ascii=False, indent=2)
    if model is None:
        model = _langchain_model
    return model(system_prompt, user_text, output_schema)
