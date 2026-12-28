"""Artifact versioning: append-only snapshots, restores and stage re-review flags.

REQ-009/ADR-021 (docs/ARCHITECTURE.md §4.8.3): every content change is a **new**
immutable ``ArtifactVersion`` row — nothing ever mutates a stored version's
``content`` in place. A writer edit records ``change_summary`` plus
``source_context={edited_from, stage_type}`` provenance; an edit to an artifact
whose owning stage is already ``approved`` re-flags that stage *and* its
dependents through :func:`flag_edit_dependencies` (REQ-047).
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import Artifact, ArtifactVersion, WorkflowStage


def snapshot(
    session: Session,
    artifact_id: int,
    content: str,
    origin: str,
    approval_status: str = "provisional",
    source_context: dict | None = None,
    change_summary: str | None = None,
) -> ArtifactVersion:
    """Append the next immutable version of ``artifact_id`` (never rewrites a row).

    ``change_summary`` (ADR-021) is the author's human note about what changed;
    ``source_context`` carries the provenance — Accept writes ``{run_id,
    stage_type}``, a pencil edit ``{edited_from, stage_type}``, a restore
    ``{restored_from}``.
    """
    artifact = session.get(Artifact, artifact_id)
    if artifact is None:
        raise ValueError(f"Artifact {artifact_id} not found.")
    max_num = session.scalar(select(func.max(ArtifactVersion.version_number)).where(ArtifactVersion.artifact_id == artifact_id)) or 0
    version = ArtifactVersion(
        artifact_id=artifact_id,
        version_number=max_num + 1,
        content=content,
        origin=origin,
        approval_status=approval_status,
        source_context=source_context,
        change_summary=change_summary,
    )
    session.add(version)
    artifact.current_version_number = max_num + 1
    session.commit()
    session.refresh(version)
    return version


def create_version(
    session: Session,
    artifact_id: int,
    content: str,
    origin: str = "writer",
    approval_status: str = "provisional",
    source_context: dict | None = None,
    change_summary: str | None = None,
    stage_type: str | None = None,
) -> ArtifactVersion:
    """Service-level version write that records edit provenance (ADR-021).

    A ``writer`` write is an author edit: unless the caller already named
    ``edited_from``, it is stamped with the version number the edit was seeded
    from (the artifact's current version), so history stays reviewable/diffable.
    ``stage_type`` is merged into ``source_context`` (ADR-016) so the two
    ``story_editor`` stages gate independently.
    """
    artifact = session.get(Artifact, artifact_id)
    if artifact is None:
        raise ValueError(f"Artifact {artifact_id} not found.")
    context = dict(source_context) if isinstance(source_context, dict) else (source_context or {})
    if stage_type and isinstance(context, dict):
        context.setdefault("stage_type", stage_type)
    if origin == "writer" and isinstance(context, dict) and "edited_from" not in context and "restored_from" not in context:
        previous = session.scalar(select(func.max(ArtifactVersion.version_number)).where(ArtifactVersion.artifact_id == artifact_id))
        if previous:
            context["edited_from"] = previous
    return snapshot(session, artifact_id, content, origin, approval_status, context, change_summary)


def current_version(session: Session, artifact_id: int) -> ArtifactVersion | None:
    artifact = session.get(Artifact, artifact_id)
    if artifact is None:
        return None
    return session.scalar(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id, ArtifactVersion.version_number == artifact.current_version_number))


def list_versions(session: Session, artifact_id: int) -> list[ArtifactVersion]:
    return list(session.scalars(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id).order_by(ArtifactVersion.version_number)))


def restore_version(session: Session, artifact_id: int, version_number: int, change_summary: str | None = None) -> ArtifactVersion:
    target = session.scalar(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id, ArtifactVersion.version_number == version_number))
    if target is None:
        raise ValueError(f"Version {version_number} not found for artifact {artifact_id}.")
    # REQ-048: the chosen content is copied into a *new* row; the historical row
    # is never rewritten.
    return snapshot(
        session,
        artifact_id,
        target.content,
        origin="writer",
        approval_status="provisional",
        source_context={"restored_from": version_number},
        change_summary=change_summary or f"Restored from version {version_number}",
    )


def _mark_later_approved(session: Session, novel_id: int, position: int) -> list[str]:
    """Flag every ``approved`` stage after ``position`` (REQ-027)."""
    flagged: list[str] = []
    later = session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.position > position)).all()
    for stage in later:
        if stage.status == "approved":
            stage.status = "needs_review"
            flagged.append(stage.stage_type)
    return flagged


def flag_edit_dependencies(session: Session, novel_id: int, stage_type: str) -> list[str]:
    """Flag the stages invalidated by an edit to ``stage_type``'s output (REQ-047).

    Refines :func:`mark_needs_review`, which only walked *later* stages:

    1. an ``approved`` **owning** stage goes to ``needs_review`` (its accepted
       content just changed, so the approval no longer describes it);
    2. every ``approved`` later stage goes to ``needs_review`` (unchanged REQ-027);
    3. dependent artifacts are never rewritten — only their stage flags, and the
       pinned ``approved_version_id`` stays put until the author re-approves
       (REQ-032).

    Returns the stage types flipped to ``needs_review`` (owning stage first).
    A non-approved owning stage (``in_progress``/``locked``) is left alone.
    """
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == stage_type))
    if stage is None:
        return []
    flagged: list[str] = []
    if stage.status == "approved":
        stage.status = "needs_review"
        flagged.append(stage.stage_type)
    flagged.extend(_mark_later_approved(session, novel_id, stage.position))
    if flagged:
        session.commit()
    return flagged


def mark_needs_review(session: Session, novel_id: int, from_stage_type: str) -> int:
    """Flag every ``approved`` stage *after* ``from_stage_type`` (REQ-027).

    The source stage itself keeps its status by design; for an edit of an
    already-approved stage's output use :func:`flag_edit_dependencies`, which
    also re-flags the owning stage (REQ-047).
    """
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == from_stage_type))
    if stage is None:
        return 0
    flagged = _mark_later_approved(session, novel_id, stage.position)
    if flagged:
        session.commit()
    return len(flagged)
