from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Novel, engine
from app.services.workflow import (
    STAGE_TYPES,
    approve_stage,
    ensure_stages,
    list_stages,
    stage_ui_fields,
)

router = APIRouter(prefix="/api/novels", tags=["stages"])


@router.get("/{novel_id}/stages")
def get_stages(novel_id: int, owner_id: str = Depends(get_current_user_id)):
    """Pipeline-ordered stages with status and the ADR-010 agent binding.

    Each object carries the existing ``stage_type``/``position``/``status``/
    ``approved_version_id`` plus the additive ``label``, ``agent_id``,
    ``modes`` and ``default_mode`` fields derived from ``STAGE_AGENT_MAP`` —
    the single source the UI binds agents to stages from.
    """
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        ensure_stages(session, novel_id)
        return [
            {
                "stage_type": s.stage_type,
                "position": s.position,
                "status": s.status,
                "approved_version_id": s.approved_version_id,
                **stage_ui_fields(s.stage_type),
            }
            for s in list_stages(session, novel_id)
        ]


@router.post("/{novel_id}/stages/{stage_type}/approve")
def approve(novel_id: int, stage_type: str, owner_id: str = Depends(get_current_user_id)):
    """Approve a stage; invalid transitions are refused with HTTP 409.

    ``approve_stage`` only allows approval from ``in_progress``/``needs_review``
    and raises ``ValueError`` for a ``locked`` or already-``approved`` stage;
    that is surfaced here as 409 with the guard message as ``detail``.
    """
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        if stage_type not in STAGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown stage '{stage_type}'.",
            )
        ensure_stages(session, novel_id)
        try:
            stage = approve_stage(session, novel_id, stage_type)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        return {"stage_type": stage.stage_type, "status": stage.status}
