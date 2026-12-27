from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Novel, engine
from app.services.workflow import approve_stage, ensure_stages, list_stages

router = APIRouter(prefix="/api/novels", tags=["stages"])


@router.get("/{novel_id}/stages")
def get_stages(novel_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        ensure_stages(session, novel_id)
        return [{"stage_type": s.stage_type, "position": s.position, "status": s.status, "approved_version_id": s.approved_version_id} for s in list_stages(session, novel_id)]


@router.post("/{novel_id}/stages/{stage_type}/approve")
def approve(novel_id: int, stage_type: str, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        ensure_stages(session, novel_id)
        stage = approve_stage(session, novel_id, stage_type)
        return {"stage_type": stage.stage_type, "status": stage.status}
