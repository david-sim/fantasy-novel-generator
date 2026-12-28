from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Artifact, ArtifactVersion, Novel, WorkflowStage, engine
from app.services.artifacts import resolve_approved_version_id, stage_kind
from app.services.stages_readiness import (
    EXPECTED_ARTIFACT_MISSING_CODE,
    stage_ready,
)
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

    ADR-016 (ARCH §4.7.3) pre-approve visibility: every entry additionally
    exposes ``artifact_kind``, ``approve_ready`` and ``approve_blocker`` from
    the ``stage_ready`` predicate (computed read-only per request; content
    bodies are never embedded here). The UI disables Approve and shows the
    named missing-artifact message from these fields without an extra round-trip.
    """
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        ensure_stages(session, novel_id)
        out = []
        for s in list_stages(session, novel_id):
            readiness = stage_ready(session, novel_id, s.stage_type)
            out.append(
                {
                    "stage_type": s.stage_type,
                    "position": s.position,
                    "status": s.status,
                    "approved_version_id": s.approved_version_id,
                    **stage_ui_fields(s.stage_type),
                    "artifact_kind": readiness["artifact_kind"],
                    "approve_ready": readiness["ready"],
                    "approve_blocker": readiness["missing"],
                }
            )
        return out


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
    """Approve a stage once its expected artifact exists; otherwise 409.

    Endpoint order (ARCH §4.7.3): ownership / ``ensure_stages`` → invalid
    ``stage_type`` 404 → locked/already-approved guard 409 → **``stage_ready``
    gate** → resolve/pin ``approved_version_id`` → ``approve_stage``.

    ADR-016 server-side gating: a crafted approve for a stage whose expected
    artifact (§4.3.1) is absent is refused with ``409 Conflict`` whose body
    carries ``detail`` = the named missing-artifact message plus the additive
    machine-readable ``code``/``artifact_kind``/``missing`` fields. There is no
    bypass path — even an explicit ``approved_version_id`` pin must pass the
    gate first.

    ``approve_stage`` keeps its own ``locked``/``approved`` guards (surfaced as
    409 with the guard message as ``detail``) for direct service callers and as
    a race-condition backstop. ADR-012 approve→record: unless the body pins
    ``approved_version_id`` (validated as an ``ArtifactVersion`` of this novel,
    else 404), the server resolves the stage's kind — scoped by ``stage_type``
    for the shared ``review`` kind (ADR-016) — and records the accepted
    working version's id.
    """
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        if stage_type not in STAGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown stage '{stage_type}'.",
            )
        ensure_stages(session, novel_id)
        stage = session.scalar(
            select(WorkflowStage).where(
                WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == stage_type
            )
        )
        if stage is not None and stage.status == "locked":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Stage '{stage_type}' is locked. Approve its predecessor first.",
            )
        if stage is not None and stage.status == "approved":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Stage '{stage_type}' is already approved.",
            )
        readiness = stage_ready(session, novel_id, stage_type)
        if not readiness["ready"]:
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "detail": readiness["missing"],
                    "code": EXPECTED_ARTIFACT_MISSING_CODE,
                    "artifact_kind": readiness["artifact_kind"],
                    "missing": readiness["missing"],
                },
            )
        approved_version_id = payload.approved_version_id if payload is not None else None
        if approved_version_id is not None:
            if not _pointer_belongs_to_novel(session, novel_id, approved_version_id):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Artifact version {approved_version_id} does not belong to novel {novel_id}.",
                )
        else:
            approved_version_id = resolve_approved_version_id(
                novel_id, stage_kind(stage_type), stage_type=stage_type, session=session
            )
        try:
            stage = approve_stage(session, novel_id, stage_type, approved_version_id)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        return {"stage_type": stage.stage_type, "status": stage.status}
