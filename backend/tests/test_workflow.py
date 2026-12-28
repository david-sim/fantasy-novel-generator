import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.agents.prompts import agent_ids, load_prompts
from app.db.models import WorkflowStage
from app.services.workflow import (
    STAGE_AGENT_MAP,
    STAGE_LABELS,
    STAGE_TYPES,
    approve_stage,
    ensure_stages,
    list_stages,
    stage_is_unlocked,
    stage_ui_fields,
)


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    WorkflowStage.__table__.create(engine)
    with Session(engine) as s:
        yield s


def _statuses(session, novel_id=1):
    return [s.status for s in list_stages(session, novel_id)]


def test_ensure_stages_creates_eight(session):
    created = ensure_stages(session, 1)
    assert len(created) == 8
    assert len(list_stages(session, 1)) == 8
    assert [s.stage_type for s in list_stages(session, 1)][0] == "creative_brief"


def test_ensure_stages_first_in_progress_rest_locked(session):
    """REQ-030 / ADR-010: creation starts exactly one stage in_progress."""
    ensure_stages(session, 1)
    assert _statuses(session) == ["in_progress"] + ["locked"] * 7
    assert _statuses(session).count("in_progress") == 1


def test_approve_unlocks_next(session):
    ensure_stages(session, 1)
    assert stage_is_unlocked(session, 1, "world_and_cast") is False
    approve_stage(session, 1, "creative_brief")
    assert stage_is_unlocked(session, 1, "creative_brief") is True
    assert stage_is_unlocked(session, 1, "world_and_cast") is True
    assert stage_is_unlocked(session, 1, "story_design") is False


def test_approve_locked_stage_raises(session):
    """ADR-010 guard: a locked stage (predecessor not approved) cannot be approved."""
    ensure_stages(session, 1)
    with pytest.raises(ValueError, match="locked"):
        approve_stage(session, 1, "draft")
    # Pipeline state is unchanged by the refused attempt.
    assert _statuses(session) == ["in_progress"] + ["locked"] * 7


def test_approve_already_approved_stage_raises(session):
    ensure_stages(session, 1)
    approve_stage(session, 1, "creative_brief")
    with pytest.raises(ValueError, match="already approved"):
        approve_stage(session, 1, "creative_brief")
    assert _statuses(session)[0] == "approved"
    # Re-approval must not promote a second successor.
    assert _statuses(session).count("in_progress") == 1


def test_approve_allowed_from_needs_review(session):
    """Approval is valid from in_progress OR needs_review (§4.2)."""
    ensure_stages(session, 1)
    stage = list_stages(session, 1)[0]
    stage.status = "needs_review"
    session.commit()
    approve_stage(session, 1, "creative_brief")
    assert _statuses(session)[0] == "approved"
    assert _statuses(session)[1] == "in_progress"


def test_approve_unknown_stage_raises(session):
    ensure_stages(session, 1)
    with pytest.raises(ValueError):
        approve_stage(session, 1, "nope")


def test_full_pipeline_exactly_one_in_progress(session):
    """REQ-032/REQ-036: each approval advances exactly one stage and the
    exactly-one-in_progress invariant holds until all 8 are approved."""
    ensure_stages(session, 1)
    for i, stage_type in enumerate(STAGE_TYPES):
        statuses = _statuses(session)
        if i < len(STAGE_TYPES) - 1:
            assert statuses.count("in_progress") == 1, f"before approving {stage_type}: {statuses}"
            assert statuses[i] == "in_progress"
        approve_stage(session, 1, stage_type)
        statuses = _statuses(session)
        assert statuses[: i + 1] == ["approved"] * (i + 1)
        if i + 1 < len(STAGE_TYPES):
            # Exactly one successor promoted, everything after still locked.
            assert statuses[i + 1] == "in_progress"
            assert statuses[i + 2 :] == ["locked"] * (len(STAGE_TYPES) - i - 2)
            assert statuses.count("in_progress") == 1
        else:
            # final_checks has no successor; the pipeline is complete.
            assert "in_progress" not in statuses
            assert statuses == ["approved"] * 8


def test_approve_records_version(session):
    ensure_stages(session, 1)
    stage = approve_stage(session, 1, "creative_brief", approved_version_id=42)
    assert stage.status == "approved"
    assert stage.approved_version_id == 42


def test_ensure_stages_idempotent(session):
    ensure_stages(session, 1)
    ensure_stages(session, 1)
    assert len(list_stages(session, 1)) == 8


def test_ensure_stages_does_not_reset_existing_statuses(session):
    """Idempotency: re-running ensure_stages never mutates stage statuses."""
    ensure_stages(session, 1)
    approve_stage(session, 1, "creative_brief")
    before = _statuses(session)
    created = ensure_stages(session, 1)
    assert created == []
    assert _statuses(session) == before


# ---------------------------------------------------------------------------
# ADR-010 stage -> agent mapping (single source of truth)
# ---------------------------------------------------------------------------

APPROVED_MAP = {
    "creative_brief": {"agent_id": "brief_coach", "modes": [], "default_mode": None},
    "world_and_cast": {"agent_id": "world_and_cast_builder", "modes": [], "default_mode": None},
    "story_design": {"agent_id": "story_architect", "modes": [], "default_mode": None},
    "draft": {
        "agent_id": "drafting_partner",
        "modes": ["brainstorm", "continue", "draft", "rewrite"],
        "default_mode": "continue",
    },
    "structural_review": {
        "agent_id": "story_editor",
        "modes": ["continuity", "developmental"],
        "default_mode": "continuity",
    },
    "editorial_passes": {
        "agent_id": "story_editor",
        "modes": ["line_copy", "continuity"],
        "default_mode": "line_copy",
    },
    "publication_preparation": {
        "agent_id": "publication_readiness_advisor",
        "modes": [],
        "default_mode": None,
    },
    # final_checks is the deliberate author-only gate: no agent runs here.
    "final_checks": {"agent_id": None, "modes": [], "default_mode": None},
}


def test_stage_agent_map_matches_approved_spec():
    """ARCHITECTURE.md §4.2 / REQUIREMENTS.md §4.1 table, verbatim."""
    assert STAGE_AGENT_MAP == APPROVED_MAP


def test_stage_agent_map_covers_all_stages_and_agents():
    assert set(STAGE_AGENT_MAP) == set(STAGE_TYPES)
    # Every prompts.json agent (all 6) is bound to at least one stage.
    bound = {cfg["agent_id"] for cfg in STAGE_AGENT_MAP.values() if cfg["agent_id"]}
    assert bound == set(agent_ids())
    # story_editor is the only agent bound to two stages; final_checks alone has none.
    assert [st for st, cfg in STAGE_AGENT_MAP.items() if cfg["agent_id"] == "story_editor"] == [
        "structural_review",
        "editorial_passes",
    ]
    assert STAGE_AGENT_MAP["final_checks"]["agent_id"] is None


def test_stage_agent_map_modes_exist_in_prompts():
    """A mode can never be offered without a prompt (ARCHITECTURE §4.2)."""
    prompts = load_prompts()["agents"]
    for stage_type, cfg in STAGE_AGENT_MAP.items():
        agent_id = cfg["agent_id"]
        if agent_id is None:
            assert cfg["modes"] == [] and cfg["default_mode"] is None
            continue
        mode_keys = set((prompts[agent_id].get("mode_prompts") or {}).keys())
        for mode in cfg["modes"]:
            assert mode in mode_keys, f"{stage_type}: mode '{mode}' has no prompt"
        if cfg["modes"]:
            assert cfg["default_mode"] in cfg["modes"]
        else:
            assert cfg["default_mode"] is None


def test_stage_labels_cover_all_stages():
    assert set(STAGE_LABELS) == set(STAGE_TYPES)


def test_stage_ui_fields_shape():
    fields = stage_ui_fields("draft")
    assert fields == {
        "label": "Draft",
        "agent_id": "drafting_partner",
        "modes": ["brainstorm", "continue", "draft", "rewrite"],
        "default_mode": "continue",
    }
    # Returned modes are a copy — mutating them must not corrupt the map.
    fields["modes"].append("hack")
    assert "hack" not in STAGE_AGENT_MAP["draft"]["modes"]
