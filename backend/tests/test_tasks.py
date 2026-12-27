from app.agents import tasks
from app.agents.prompts import get_prose_defaults


def _capture_invoke():
    captured = {}

    def invoke(payload):
        captured.update(payload)
        return {"result": {"ok": True}, "usage": {}}

    return invoke, captured


def test_brief_coach_agent_id():
    invoke, captured = _capture_invoke()
    tasks.brief_coach("clarify premise", invoke=invoke)
    assert captured["manifest"]["agent_id"] == "brief_coach"


def test_drafting_partner_mode_and_prose_config():
    invoke, captured = _capture_invoke()
    tasks.drafting_partner("continue", mode="continue", prose_config=get_prose_defaults(), invoke=invoke)
    assert captured["manifest"]["agent_id"] == "drafting_partner"
    assert captured["mode"] == "continue"
    assert "CRAFT REQUIREMENTS" in captured["system_prompt"]


def test_drafting_partner_retrieves_canon(monkeypatch):
    def fake(kind, query, novel_id, k=5, max_chars=700):
        return [{"text": kind}]

    monkeypatch.setattr(tasks, "retrieve", fake)
    invoke, captured = _capture_invoke()
    tasks.drafting_partner("write a scene", novel_id=1, invoke=invoke)
    assert "retrieved_canon" in captured["manifest"]
    assert "magic" in captured["manifest"]["retrieved_canon"]


def test_all_agents_reachable(monkeypatch):
    monkeypatch.setattr(tasks, "retrieve", lambda *a, **k: [])
    invoke, _ = _capture_invoke()
    tasks.brief_coach("x", invoke=invoke)
    tasks.world_and_cast_builder("x", novel_id=1, invoke=invoke)
    tasks.story_architect("x", invoke=invoke)
    tasks.drafting_partner("x", invoke=invoke)
    tasks.story_editor("x", mode="continuity", invoke=invoke)
    tasks.publication_readiness_advisor("x", invoke=invoke)
