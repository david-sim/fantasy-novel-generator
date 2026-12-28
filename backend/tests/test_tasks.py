import inspect

from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.agents import tasks
from app.agents.prompts import get_agent, get_prose_defaults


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


# ---------------------------------------------------------------------------
# T-059 — the brief coach must receive the novel's own fields + prose defaults.
#
# Root cause: brief_coach passed only {"instruction": ...} although prompts.json
# declares inputs [author_idea, current_brief_fields, instruction], so the coach
# had to ask the author for the title/genre/tone/themes and POV/tense/chapter
# length they had already filled in.
# ---------------------------------------------------------------------------

NOVEL_FIELDS = {
    "title": "The Drowned Court",
    "genre": "epic fantasy",
    "tone": "melancholy, political",
    "themes": "inheritance, water, duty",
    "synopsis": "A storm-born heir returns to a court under the sea.",
}


def test_brief_coach_declares_novel_id_for_the_worker():
    """The worker forwards ``novel_id`` only to tasks whose signature has it."""
    assert "novel_id" in inspect.signature(tasks.brief_coach).parameters


def test_brief_coach_seeds_declared_inputs_from_the_novel(monkeypatch):
    monkeypatch.setattr(tasks, "_novel_fields", lambda novel_id: dict(NOVEL_FIELDS))
    invoke, captured = _capture_invoke()

    tasks.brief_coach("sharpen the premise", novel_id=7, invoke=invoke)

    inputs = captured["inputs"]
    # Every input brief_coach declares in prompts.json is now populated.
    declared = set(get_agent("brief_coach")["inputs"])
    assert {"instruction", "author_idea", "current_brief_fields"} <= declared
    assert declared <= set(inputs), f"missing declared inputs: {declared - set(inputs)}"
    # author_idea is the novel's synopsis, not an invented premise.
    assert inputs["author_idea"] == NOVEL_FIELDS["synopsis"]
    # current_brief_fields carries the novel's own title/genre/tone/themes.
    assert inputs["current_brief_fields"] == NOVEL_FIELDS
    # POV / tense / lengths come from the prose defaults instead of a question.
    defaults = get_prose_defaults()
    prose = inputs["prose_config"]
    assert prose["pov"] == defaults["pov"]
    assert prose["tense"] == defaults["tense"]
    assert prose["chapter_length"] == defaults["chapter_length"]
    assert prose["scene_length"] == defaults["scene_length"]
    assert prose["style_guide"] == defaults["style_guide"]
    # The manifest/prose_config contract the runner already relies on is intact.
    assert captured["manifest"]["prose_config"] == defaults
    assert captured["manifest"]["instruction"] == "sharpen the premise"


def test_brief_coach_reads_the_stored_novel_row(monkeypatch):
    """End-to-end within the task: a real Novel row reaches the coach inputs."""
    import app.db.models as models
    from app.db.models import Novel

    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Novel.__table__.create(engine)
    with Session(engine) as session:
        session.add(Novel(id=7, owner_id="owner-1", **NOVEL_FIELDS))
        session.commit()
    monkeypatch.setattr(models, "engine", engine)
    invoke, captured = _capture_invoke()

    tasks.brief_coach("propose a brief", novel_id=7, invoke=invoke)

    inputs = captured["inputs"]
    assert inputs["author_idea"] == NOVEL_FIELDS["synopsis"]
    assert inputs["current_brief_fields"]["title"] == "The Drowned Court"
    assert inputs["current_brief_fields"]["genre"] == "epic fantasy"
    assert inputs["current_brief_fields"]["tone"] == "melancholy, political"
    assert inputs["current_brief_fields"]["themes"] == "inheritance, water, duty"


def test_brief_coach_falls_back_to_title_and_genre_without_a_synopsis(monkeypatch):
    monkeypatch.setattr(tasks, "_novel_fields", lambda novel_id: {"title": "Ash Court", "genre": "dark fantasy", "tone": "   "})
    invoke, captured = _capture_invoke()

    tasks.brief_coach("enhance the brief", novel_id=3, invoke=invoke)

    inputs = captured["inputs"]
    assert inputs["author_idea"] == "Ash Court — dark fantasy"
    # Blank/None fields are omitted so the coach can tell empty from answered.
    assert inputs["current_brief_fields"] == {"title": "Ash Court", "genre": "dark fantasy"}


def test_brief_coach_without_novel_context_invents_nothing(monkeypatch):
    monkeypatch.setattr(tasks, "_novel_fields", lambda novel_id: {})
    invoke, captured = _capture_invoke()

    tasks.brief_coach("start from scratch", novel_id=9, invoke=invoke)

    inputs = captured["inputs"]
    assert "author_idea" not in inputs
    assert "current_brief_fields" not in inputs
    # Prose defaults are still offered, so POV/tense stay proposals not questions.
    assert inputs["prose_config"]["pov"] == get_prose_defaults()["pov"]


def test_brief_coach_survives_an_unreachable_database(monkeypatch):
    """Optional context must never lose a run (mirrors _chapter_content)."""
    import app.db.models as models

    # No tables created: the lookup errors and degrades to "no novel context".
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    monkeypatch.setattr(models, "engine", engine)
    invoke, captured = _capture_invoke()

    tasks.brief_coach("clarify", novel_id=11, invoke=invoke)

    inputs = captured["inputs"]
    assert inputs["instruction"] == "clarify"
    assert "current_brief_fields" not in inputs


def test_novel_fields_omits_empty_values_and_missing_novels(monkeypatch):
    import app.db.models as models
    from app.db.models import Novel

    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Novel.__table__.create(engine)
    with Session(engine) as session:
        session.add(Novel(id=1, owner_id="owner-1", title="Only A Title", genre=None, tone="", themes="  ", synopsis=None))
        session.commit()
    monkeypatch.setattr(models, "engine", engine)

    assert tasks._novel_fields(1) == {"title": "Only A Title"}
    assert tasks._novel_fields(999) == {}
    assert tasks._novel_fields(None) == {}
    assert tasks._brief_inputs({}) == {}


def test_brief_coach_does_not_mutate_the_cached_prose_defaults():
    invoke, captured = _capture_invoke()
    defaults = get_prose_defaults()
    before = {key: (dict(value) if isinstance(value, dict) else value) for key, value in defaults.items()}

    tasks.brief_coach("clarify", invoke=invoke)

    captured["inputs"]["prose_config"]["pov"] = "mutated"
    assert defaults == before
