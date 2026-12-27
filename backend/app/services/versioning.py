from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import Artifact, ArtifactVersion, WorkflowStage


def snapshot(session: Session, artifact_id: int, content: str, origin: str, approval_status: str = "provisional", source_context: dict | None = None) -> ArtifactVersion:
    artifact = session.get(Artifact, artifact_id)
    if artifact is None:
        raise ValueError(f"Artifact {artifact_id} not found.")
    max_num = session.scalar(select(func.max(ArtifactVersion.version_number)).where(ArtifactVersion.artifact_id == artifact_id)) or 0
    version = ArtifactVersion(artifact_id=artifact_id, version_number=max_num + 1, content=content, origin=origin, approval_status=approval_status, source_context=source_context)
    session.add(version)
    artifact.current_version_number = max_num + 1
    session.commit()
    session.refresh(version)
    return version


def current_version(session: Session, artifact_id: int) -> ArtifactVersion | None:
    artifact = session.get(Artifact, artifact_id)
    if artifact is None:
        return None
    return session.scalar(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id, ArtifactVersion.version_number == artifact.current_version_number))


def list_versions(session: Session, artifact_id: int) -> list[ArtifactVersion]:
    return list(session.scalars(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id).order_by(ArtifactVersion.version_number)))


def restore_version(session: Session, artifact_id: int, version_number: int) -> ArtifactVersion:
    target = session.scalar(select(ArtifactVersion).where(ArtifactVersion.artifact_id == artifact_id, ArtifactVersion.version_number == version_number))
    if target is None:
        raise ValueError(f"Version {version_number} not found for artifact {artifact_id}.")
    return snapshot(session, artifact_id, target.content, origin="writer", approval_status="provisional", source_context={"restored_from": version_number})


def mark_needs_review(session: Session, novel_id: int, from_stage_type: str) -> int:
    stage = session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.stage_type == from_stage_type))
    if stage is None:
        return 0
    later = session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id, WorkflowStage.position > stage.position)).all()
    count = 0
    for s in later:
        if s.status == "approved":
            s.status = "needs_review"
            count += 1
    session.commit()
    return count
