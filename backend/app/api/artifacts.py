from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Artifact, Novel, engine
from app.services.versioning import list_versions, restore_version, snapshot

router = APIRouter(prefix="/api", tags=["artifacts"])


class ArtifactCreate(BaseModel):
    kind: str


class VersionCreate(BaseModel):
    content: str
    origin: str = "writer"
    approval_status: str = "provisional"


@router.post("/novels/{novel_id}/artifacts", status_code=201)
def create_artifact(novel_id: int, payload: ArtifactCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        artifact = Artifact(owner_id=owner_id, novel_id=novel_id, kind=payload.kind)
        session.add(artifact)
        session.commit()
        session.refresh(artifact)
        return {"id": artifact.id, "kind": artifact.kind, "current_version_number": artifact.current_version_number}


@router.get("/novels/{novel_id}/artifacts")
def list_artifacts(novel_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        artifacts = session.scalars(select(Artifact).where(Artifact.novel_id == novel_id)).all()
        return [{"id": a.id, "kind": a.kind, "current_version_number": a.current_version_number} for a in artifacts]


@router.post("/artifacts/{artifact_id}/versions", status_code=201)
def create_version(artifact_id: int, payload: VersionCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        artifact = require_owned(session, Artifact, artifact_id, owner_id)
        version = snapshot(session, artifact.id, payload.content, payload.origin, payload.approval_status)
        return {"id": version.id, "version_number": version.version_number}


@router.get("/artifacts/{artifact_id}/versions")
def get_versions(artifact_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Artifact, artifact_id, owner_id)
        return [{"version_number": v.version_number, "origin": v.origin, "approval_status": v.approval_status} for v in list_versions(session, artifact_id)]


@router.post("/artifacts/{artifact_id}/versions/{version_number}/restore")
def restore(artifact_id: int, version_number: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Artifact, artifact_id, owner_id)
        version = restore_version(session, artifact_id, version_number)
        return {"version_number": version.version_number}
