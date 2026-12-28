from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Artifact, ArtifactVersion, Novel, engine
from app.services.artifacts import resolve_approved_version_id, stage_kind
from app.services.workflow import (
    STAGE_TYPES,
    approve_stage,
    ensure_stages,
    list_stages,
    stage_ui_fields,
)

router = APIRouter(prefix="/api/novels", tags=["stages"])


class StageApproveRequest(BaseModel):
    """Optional approve body (ADR-012 / ARCHITECTURE §4.5).

    ``approved_version_id`` explicitly pins the accepted ``ArtifactVersion``
    (primary key) for the stage; when omitted the server resolves it from the
    stage's artifact kind.
    """

    approved_version_id: int | None = None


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


def _pointer_belongs_to_novel(session: Session, novel_id: int, version_id: int) -> bool:
    """True if ``version_id`` is an ``ArtifactVersion`` of this novel's artifact."""
    version = session.get(ArtifactVersion, version_id)
    if version is None:
        return False
    artifact = session.get(Artifact, version.artifact_id)
    return artifact is not None and artifact.novel_id == novel_id


@router.post("/{novel_id}/stages/{stage_type}/approve")
def approve(
    novel_id: int,
    stage_type: str,
    payload: StageApproveRequest | None = None,
    owner_id: str = Depends(get_current_user_id),
):
    """Approve a stage; invalid transitions are refused with HTTP 409.

    ``approve_stage`` only allows approval from ``in_progress``/``needs_review``
    and raises ``ValueError`` for a ``locked`` or already-``approved`` stage;
    that is surfaced here as 409 with the guard message as ``detail``.

    ADR-012 approve→record loop: unless the body pins ``approved_version_id``
    (validated as an ``ArtifactVersion`` of this novel, else 404), the server
    resolves the stage's kind via ``stage_kind`` and records the accepted
    working version's id with ``resolve_approved_version_id``. Stages with
    nothing accepted approve without a recorded pointer (author-only gates
    stay approvable).
    """
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        if stage_type not in STAGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown stage '{stage_type}'.",
            )
        ensure_stages(session, novel_id)
        approved_version_id = payload.approved_version_id if payload is not None else None
        if approved_version_id is not None:
            if not _pointer_belongs_to_novel(session, novel_id, approved_version_id):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Artifact version {approved_version_id} does not belong to novel {novel_id}.",
                )
        else:
            approved_version_id = resolve_approved_version_id(
                novel_id, stage_kind(stage_type), session=session
            )
        try:
            stage = approve_stage(session, novel_id, stage_type, approved_version_id)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        return {"stage_type": stage.stage_type, "status": stage.status}
