from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Artifact, Novel, engine
from app.services.materialize import (
    materialize_canon_records,
    materialize_plan_slots,
    parse_document,
)
from app.services.versioning import list_versions, restore_version, snapshot

router = APIRouter(prefix="/api", tags=["artifacts"])


class ArtifactCreate(BaseModel):
    kind: str


class VersionCreate(BaseModel):
    content: str
    origin: str = "writer"
    approval_status: str = "provisional"
    # ADR-012 provenance (e.g. {"run_id": ...}) recorded with the snapshot.
    source_context: dict | None = None
    # ADR-016 (ARCH §4.7.3): the owning stage of the Accept. Merged into
    # ``source_context`` as ``stage_type`` so the two ``story_editor`` stages
    # gate and record independently. Additive: a dict in source_context wins.
    stage_type: str | None = None


def _materialize_accepted(session: Session, artifact: Artifact, version_id: int, content: str) -> dict:
    """Typed-row materialization riding on an Accept write (ADR-014/015).

    ``plan`` Accepts materialize the chapter grid into ordered ``Chapter``
    slot rows (existing content preserved); ``canon`` Accepts materialize
    typed records into ``Character``/``Creature``/``CanonRecord``. Non-JSON
    or grid-less documents materialize nothing and never fail the version
    write. Returns the additive ``materialized`` response fragment.
    """
    doc = parse_document(content)
    if doc is None:
        return {}
    if artifact.kind == "plan":
        slots = materialize_plan_slots(session, artifact.novel_id, doc)
        return {"materialized": {"chapter_slots": slots}} if slots else {}
    if artifact.kind == "canon":
        counts = materialize_canon_records(
            session, artifact.novel_id, artifact.owner_id, doc, artifact_version_id=version_id
        )
        return {"materialized": counts} if any(counts.values()) else {}
    return {}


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
        source_context = dict(payload.source_context) if isinstance(payload.source_context, dict) else payload.source_context
        if payload.stage_type:
            if not isinstance(source_context, dict):
                source_context = source_context or {}
            source_context.setdefault("stage_type", payload.stage_type)
        version = snapshot(
            session,
            artifact.id,
            payload.content,
            payload.origin,
            payload.approval_status,
            source_context,
        )
        body = {"id": version.id, "version_number": version.version_number}
        body.update(_materialize_accepted(session, artifact, version.id, payload.content))
        return body


@router.get("/artifacts/{artifact_id}/versions")
def get_versions(artifact_id: int, owner_id: str = Depends(get_current_user_id)):
    """List an artifact's versions with content (ADR-012 / ARCH §4.5).

    Accepted candidates must be readable back for display and downstream
    retrieval, so each entry now carries ``content`` and ``source_context``
    alongside the existing metadata fields.
    """
    with Session(engine) as session:
        require_owned(session, Artifact, artifact_id, owner_id)
        return [
            {
                "version_number": v.version_number,
                "origin": v.origin,
                "approval_status": v.approval_status,
                "content": v.content,
                "source_context": v.source_context,
            }
            for v in list_versions(session, artifact_id)
        ]


@router.post("/artifacts/{artifact_id}/versions/{version_number}/restore")
def restore(artifact_id: int, version_number: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Artifact, artifact_id, owner_id)
        version = restore_version(session, artifact_id, version_number)
        return {"version_number": version.version_number}
