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


def ensure_stages(session: Session, novel_id: int) -> list[WorkflowStage]:
    existing = {s.stage_type for s in session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id)).all()}
    created: list[WorkflowStage] = []
    for i, stage_type in enumerate(STAGE_TYPES):
        if stage_type not in existing:
            stage = WorkflowStage(novel_id=novel_id, stage_type=stage_type, position=i, status="locked")
            session.add(stage)
            created.append(stage)
    session.commit()
    return created


def list_stages(session: Session, novel_id: int) -> list[WorkflowStage]:
    return list(session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id).order_by(WorkflowStage.position)).all())


def approve_stage(session: Session, novel_id: int, stage_type: str, approved_version_id: int | None = None) -> WorkflowStage:
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == stage_type))
    if stage is None:
        raise ValueError(f"Unknown stage '{stage_type}' for novel {novel_id}.")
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
