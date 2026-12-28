from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import WorkflowStage

STAGE_TYPES: list[str] = [
    "creative_brief",
    "world_and_cast",
    "story_design",
    "draft",
    "structural_review",
    "editorial_passes",
    "publication_preparation",
    "final_checks",
]

# ADR-010 / docs/ARCHITECTURE.md §4.2: the single source of truth for the
# stage -> agent binding and the stage-specific mode subset + default. The
# UI must bind agents to stages only from this map (served through
# GET /api/novels/{id}/stages) and never hardcode its own table.
#
# - ``agent_id`` is a ``prompts.json`` agent key; ``final_checks`` is the
#   deliberate author-only gate with no agent (``None``).
# - ``modes`` are ``mode_prompts`` keys of that agent, in offer order; an
#   empty list means the agent runs as a single pass (no mode choice).
# - ``story_editor`` is intentionally bound to two stages, differentiated
#   by its per-stage mode subsets.
STAGE_AGENT_MAP: dict[str, dict] = {
    "creative_brief": {
        "agent_id": "brief_coach",
        "modes": [],
        "default_mode": None,
    },
    "world_and_cast": {
        "agent_id": "world_and_cast_builder",
        "modes": [],
        "default_mode": None,
    },
    "story_design": {
        "agent_id": "story_architect",
        "modes": [],
        "default_mode": None,
    },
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
    "final_checks": {
        "agent_id": None,
        "modes": [],
        "default_mode": None,
    },
}

# Human-readable stage names for the UI rail (REQUIREMENTS.md §4).
STAGE_LABELS: dict[str, str] = {
    "creative_brief": "Creative Brief",
    "world_and_cast": "World and Cast",
    "story_design": "Story Design",
    "draft": "Draft",
    "structural_review": "Structural Review",
    "editorial_passes": "Editorial Passes",
    "publication_preparation": "Publication Preparation",
    "final_checks": "Final Checks",
}


def stage_ui_fields(stage_type: str) -> dict:
    """Derive the additive GET /stages fields (label/agent_id/modes/default_mode).

    Raises ``KeyError`` for a stage type outside ``STAGE_TYPES``; callers must
    validate stage identifiers before reaching this point.
    """
    binding = STAGE_AGENT_MAP[stage_type]
    return {
        "label": STAGE_LABELS[stage_type],
        "agent_id": binding["agent_id"],
        "modes": list(binding["modes"]),
        "default_mode": binding["default_mode"],
    }


def ensure_stages(session: Session, novel_id: int) -> list[WorkflowStage]:
    """Create any missing stage rows for a novel (idempotent).

    REQ-030 (manual start): position 0 (``creative_brief``) is created
    ``in_progress`` and positions 1-7 are created ``locked`` — exactly one
    stage is ``in_progress`` at creation, and no agent/LLM run is triggered.
    Existing stages keep their current status untouched (no reset), and
    nothing is enqueued here (REQ-031).
    """
    existing = {s.stage_type for s in session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id)).all()}
    created: list[WorkflowStage] = []
    for i, stage_type in enumerate(STAGE_TYPES):
        if stage_type not in existing:
            status = "in_progress" if i == 0 else "locked"
            stage = WorkflowStage(novel_id=novel_id, stage_type=stage_type, position=i, status=status)
            session.add(stage)
            created.append(stage)
    session.commit()
    return created


def list_stages(session: Session, novel_id: int) -> list[WorkflowStage]:
    return list(session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id).order_by(WorkflowStage.position)).all())


def approve_stage(session: Session, novel_id: int, stage_type: str, approved_version_id: int | None = None) -> WorkflowStage:
    """Approve a stage and promote its immediate successor (ADR-010 / REQ-032).

    Valid only from ``in_progress`` or ``needs_review``. Approving a ``locked``
    stage (predecessor not yet approved) or an already-``approved`` stage is
    refused by raising ``ValueError`` — the API layer maps that to HTTP 409
    and the pipeline state is left unchanged. On success the stage becomes
    ``approved`` (recording ``approved_version_id`` when supplied) and the
    next stage moves from ``locked`` to ``in_progress``; ``final_checks``
    has no successor and completes the pipeline.
    """
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == stage_type))
    if stage is None:
        raise ValueError(f"Unknown stage '{stage_type}' for novel {novel_id}.")
    if stage.status == "locked":
        raise ValueError(
            f"Stage '{stage_type}' is locked. Approve its predecessor first."
        )
    if stage.status == "approved":
        raise ValueError(f"Stage '{stage_type}' is already approved.")
    stage.status = "approved"
    if approved_version_id is not None:
        stage.approved_version_id = approved_version_id
    nxt = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.position == stage.position + 1))
    if nxt is not None and nxt.status == "locked":
        nxt.status = "in_progress"
    session.commit()
    return stage


def stage_is_unlocked(session: Session, novel_id: int, stage_type: str) -> bool:
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == stage_type))
    return stage is not None and stage.status != "locked"
