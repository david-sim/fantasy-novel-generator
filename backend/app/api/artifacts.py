"""Artifact + version endpoints (ADR-012/ADR-021).

Append-only by construction: the only writes here create an ``Artifact`` or a new
``ArtifactVersion`` row. There is deliberately **no** PATCH/PUT route that mutates
a version's ``content`` in place (REQ-009/REQ-047) — edits and restores both post
a new version.
"""

from fastapi import APIRouter, Body, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Artifact, Novel, engine
from app.services.artifacts import KIND_OWNING_STAGES
from app.services.materialize import (
    materialize_canon_records,
    materialize_plan_slots,
    parse_document,
)
from app.services.versioning import create_version as record_version
from app.services.versioning import (
    flag_edit_dependencies,
    list_versions,
    restore_version,
)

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
    # ADR-021 (ARCH §4.8.3): the author's change note for this version. Additive
    # and nullable. A ``writer`` write is additionally stamped with
    # ``source_context.edited_from`` and re-flags its stage dependencies.
    change_summary: str | None = None


class RestoreRequest(BaseModel):
    """Optional body for a restore: the author's note for the new version."""

    change_summary: str | None = None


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
    """Append a new immutable version (Accept, pencil edit or manual write).

    ADR-021: no path here mutates an existing version's ``content``. A
    ``writer`` write is an author edit — it records ``change_summary`` plus
    ``source_context.edited_from`` (the version the form was seeded from) and
    re-flags the owning stage and its approved dependents as ``needs_review``.
    An ``agent`` Accept changes no stage status.
    """
    with Session(engine) as session:
        artifact = require_owned(session, Artifact, artifact_id, owner_id)
        source_context = dict(payload.source_context) if isinstance(payload.source_context, dict) else payload.source_context
        if payload.stage_type:
            if not isinstance(source_context, dict):
                source_context = source_context or {}
            source_context.setdefault("stage_type", payload.stage_type)
        version = record_version(
            session,
            artifact.id,
            payload.content,
            payload.origin,
            payload.approval_status,
            source_context,
            payload.change_summary,
        )
        body = {"id": version.id, "version_number": version.version_number, "change_summary": version.change_summary, "source_context": version.source_context}
        body.update(_materialize_accepted(session, artifact, version.id, payload.content))
        if payload.origin == "writer":
            context = version.source_context if isinstance(version.source_context, dict) else {}
            if context.get("edited_from") or context.get("stage_type"):
                body["needs_review_stages"] = _flag_edit(session, artifact, payload.stage_type)
        return body


def _flag_edit(session: Session, artifact: Artifact, stage_type: str | None) -> list[str]:
    """Stages re-flagged after a writer edit of ``artifact`` (REQ-047).

    The owning stage comes from the request's ``stage_type`` when supplied (the
    two ``review`` stages share a kind), else from the §4.5 kind→stage table. An
    artifact kind with no owning stage (``world``, ``style_sheet``, ...) flags
    nothing.
    """
    owner = stage_type or (KIND_OWNING_STAGES.get(artifact.kind) or (None,))[0]
    if not owner:
        return []
    return flag_edit_dependencies(session, artifact.novel_id, owner)


@router.get("/artifacts/{artifact_id}/versions")
def get_versions(artifact_id: int, owner_id: str = Depends(get_current_user_id)):
    """List an artifact's versions with content (ADR-012 / ARCH §4.5).

    Accepted candidates must be readable back for display and downstream
    retrieval, so each entry carries ``content`` and ``source_context`` alongside
    the metadata. ADR-021 adds ``change_summary`` (and ``created_at``) so the
    version-history panel can render provenance + a diff seed.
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
                "change_summary": v.change_summary,
                "created_at": v.created_at.isoformat() if v.created_at else None,
            }
            for v in list_versions(session, artifact_id)
        ]


@router.post("/artifacts/{artifact_id}/versions/{version_number}/restore")
def restore(artifact_id: int, version_number: int, payload: RestoreRequest | None = Body(default=None), owner_id: str = Depends(get_current_user_id)):
    """Restore a historical version **as a new version** (REQ-048).

    The chosen content is copied forward; no historical row is rewritten.
    ``change_summary`` is optional in the body and defaults to a restore note.
    """
    with Session(engine) as session:
        artifact = require_owned(session, Artifact, artifact_id, owner_id)
        version = restore_version(session, artifact_id, version_number, payload.change_summary if payload else None)
        context = version.source_context if isinstance(version.source_context, dict) else {}
        return {
            "id": version.id,
            "version_number": version.version_number,
            "change_summary": version.change_summary,
            "source_context": version.source_context,
            "needs_review_stages": _flag_edit(session, artifact, context.get("stage_type")),
        }
