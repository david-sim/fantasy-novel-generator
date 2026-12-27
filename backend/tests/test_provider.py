from app.agents.prompts import get_prose_defaults
from app.agents.runner import build_system_prompt
from app.agents.provider import default_invoke


def test_default_invoke_composes_prompt():
    payload = {
        "system_prompt": build_system_prompt("drafting_partner", mode="draft", prose_config=get_prose_defaults()),
        "inputs": {"instruction": "write a scene"},
        "output_schema": {"options": "candidate texts"},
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
    assert captured["output_schema"] == {"options": "candidate texts"}


def test_default_invoke_returns_model_result():
    payload = {"system_prompt": "S", "inputs": {"x": 1}, "output_schema": {}}
    out = default_invoke(payload, model=lambda s, u, o: {"result": "done", "usage": {}})
    assert out == {"result": "done", "usage": {}}
