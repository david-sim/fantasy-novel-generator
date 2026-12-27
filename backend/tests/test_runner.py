from app.agents.prompts import get_prose_defaults
from app.agents.runner import build_context_manifest, build_system_prompt, render_template, run_agent


def test_render_template_dot_paths():
    ctx = {"pov": "third_limited", "chapter_length": {"min_words": 1800, "max_words": 4500}}
    assert render_template("POV {pov}, {chapter_length.min_words}-{chapter_length.max_words}", ctx) == "POV third_limited, 1800-4500"


def test_render_template_leaves_unknown():
    assert render_template("unknown {nope}", {}) == "unknown {nope}"


def test_build_system_prompt_includes_rules_and_resolves_pov():
    pd = get_prose_defaults()
    prompt = build_system_prompt("drafting_partner", mode="draft", prose_config=pd)
    assert "Assist, don't author autonomously" in prompt
    assert "CRAFT REQUIREMENTS" in prompt
    assert pd["pov"] in prompt


def test_build_context_manifest_scopes():
    m = build_context_manifest("drafting_partner", "write a scene", selected_text="The door", retrieved_canon={"magic": "ice only"}, prose_config=get_prose_defaults(), exclusions=["character X"])
    assert m["agent_id"] == "drafting_partner"
    assert m["instruction"] == "write a scene"
    assert m["selected_text"] == "The door"
    assert m["retrieved_canon"] == {"magic": "ice only"}
    assert "exclusions" in m


def test_run_agent_uses_injected_invoke():
    captured = {}

    def fake(payload):
        captured.update(payload)
        return {"result": {"ok": True}, "usage": {"tokens": 42}}

    out = run_agent("brief_coach", {"instruction": "clarify"}, invoke=fake, prose_config=get_prose_defaults())
    assert out == {"result": {"ok": True}, "usage": {"tokens": 42}}
    assert captured["manifest"]["agent_id"] == "brief_coach"
    assert captured["output_schema"]
    assert "clarifying_questions" in captured["output_schema"]
    assert "Assist, don't author autonomously" in captured["system_prompt"]


def test_run_agent_default_invoke_delegates_to_provider(monkeypatch):
    from app.agents import runner

    def fake_default(payload):
        return {"result": {"via": "provider"}, "usage": {}}

    monkeypatch.setattr("app.agents.provider.default_invoke", fake_default)
    out = runner.run_agent("brief_coach", {"instruction": "clarify"})
    assert out["result"] == {"via": "provider"}
