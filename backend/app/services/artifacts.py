"""Artifact resolution for the accept→persist→retrieve flow (ADR-012).

Implements ``docs/ARCHITECTURE.md`` §4.5: the next stage's agent must receive
the *accepted/approved* content for a kind, resolved deterministically (never
"latest timestamp") in this order:

1. ``WorkflowStage.approved_version_id`` of the stage owning the kind, when
   that stage is ``approved`` (the version the author approved);
2. otherwise the artifact's latest version explicitly marked
   ``approval_status == "approved"``;
3. otherwise the artifact's current working version (an accepted-but-not-yet
   -approved candidate still feeds forward within the same stage context);
4. otherwise ``None``.

The returned content is untrusted *data* (prompt-injection controls in
ARCHITECTURE §5 still apply at prompt assembly time).
"""

from __future__ import annotations

import logging

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db.models import Artifact, ArtifactVersion, WorkflowStage, engine
from app.services.versioning import current_version

logger = logging.getLogger(__name__)

# Artifact kind -> workflow stage(s) whose approval records the working
# version for that kind (docs/ARCHITECTURE.md §4.5 table). ``story_editor``
# findings persist as ``review`` from two stages; kinds absent here (world,
# character, outline, scene, style_sheet) have no owning stage and resolve via
# rules 2-4 only.
KIND_OWNING_STAGES: dict[str, tuple[str, ...]] = {
    "brief": ("creative_brief",),
    "canon": ("world_and_cast",),
    "plan": ("story_design",),
    "manuscript": ("draft",),
    "review": ("structural_review", "editorial_passes"),
    "checklist": ("publication_preparation",),
    "final_review": ("final_checks",),
}

# ``stage_kind`` lookup: the inverse of ``KIND_OWNING_STAGES`` (the §4.5 table
# maps each stage to exactly one kind; the two ``story_editor`` stages share
# ``review``). Every ``STAGE_TYPES`` entry has a kind, but callers should still
# treat a missing key as "no artifact to record".
STAGE_OWNED_KINDS: dict[str, str] = {
    stage_type: kind for kind, stage_types in KIND_OWNING_STAGES.items() for stage_type in stage_types
}


def stage_kind(stage_type: str) -> str | None:
    """Artifact kind whose accepted versions the ``stage_type`` approves (ADR-012).

    Reverse of the ``KIND_OWNING_STAGES`` table; ``None`` for a stage type with
    no mapped kind.
    """
    return STAGE_OWNED_KINDS.get(stage_type)


def _approved_stage_version(session: Session, artifact: Artifact) -> ArtifactVersion | None:
    """Resolve ``WorkflowStage.approved_version_id`` for the kind's owning stage."""
    stage_types = KIND_OWNING_STAGES.get(artifact.kind)
    if not stage_types:
        return None
    stage = session.scalar(
        select(WorkflowStage)
        .where(
            WorkflowStage.novel_id == artifact.novel_id,
            WorkflowStage.stage_type.in_(stage_types),
            WorkflowStage.status == "approved",
            WorkflowStage.approved_version_id.is_not(None),
        )
        .order_by(WorkflowStage.position)
    )
    if stage is None:
        return None
    version = session.get(ArtifactVersion, stage.approved_version_id)
    if version is not None and version.artifact_id == artifact.id:
        return version
    # Tolerate an approved_version_id recorded as a per-artifact version
    # number instead of the ArtifactVersion primary key.
    return session.scalar(
        select(ArtifactVersion).where(
            ArtifactVersion.artifact_id == artifact.id,
            ArtifactVersion.version_number == stage.approved_version_id,
        )
    )


def _explicitly_approved_version(session: Session, artifact: Artifact) -> ArtifactVersion | None:
    """Latest version whose own ``approval_status`` is ``approved``."""
    return session.scalar(
        select(ArtifactVersion)
        .where(
            ArtifactVersion.artifact_id == artifact.id,
            ArtifactVersion.approval_status == "approved",
        )
        .order_by(ArtifactVersion.version_number.desc())
        .limit(1)
    )


def resolve_artifact_version(session: Session, artifact: Artifact) -> ArtifactVersion | None:
    """Pick the version ``get_approved_artifact`` should return for an artifact."""
    return (
        _approved_stage_version(session, artifact)
        or _explicitly_approved_version(session, artifact)
        or current_version(session, artifact.id)
    )


def _artifacts_of_kind(session: Session, novel_id: int, kind: str) -> list[Artifact]:
    """All artifacts of ``kind`` for this novel exactly, oldest id first."""
    return list(
        session.scalars(
            select(Artifact).where(Artifact.novel_id == novel_id, Artifact.kind == kind).order_by(Artifact.id)
        )
    )


def _stage_tagged_versions(session: Session, artifact: Artifact, stage_type: str) -> list[ArtifactVersion]:
    """Versions whose Accept provenance names ``stage_type`` (ADR-016).

    ``source_context`` carries ``{run_id, stage_type}``; highest version
    number first.
    """
    rows = session.scalars(
        select(ArtifactVersion)
        .where(ArtifactVersion.artifact_id == artifact.id)
        .order_by(ArtifactVersion.version_number.desc())
    )
    tagged: list[ArtifactVersion] = []
    for version in rows:
        context = version.source_context if isinstance(version.source_context, dict) else {}
        if context.get("stage_type") == stage_type and version.content:
            tagged.append(version)
    return tagged


def resolve_approved_version_id(
    novel_id: int | None,
    kind: str | None,
    *,
    stage_type: str | None = None,
    session: Session | None = None,
) -> int | None:
    """``ArtifactVersion`` primary key of the stage's accepted working version (ADR-012).

    Used at stage-approval time (ARCHITECTURE §4.5 step 2): resolve the kind's
    artifact for ``novel_id`` and record the id of the version to feed forward
    — the latest version explicitly marked ``approved``, else the artifact's
    current working version (the version Accept just wrote). The downstream
    resolution order's stage-pointer rule is deliberately *not* applied here:
    at approve time it can only point at a *different* owning stage's earlier
    decision (e.g. ``structural_review`` when approving ``editorial_passes``),
    never at this stage's accepted candidate. Returns ``None`` when nothing of
    the kind has been accepted, so the caller can approve without recording.

    ADR-016 ``stage_type`` scope: for a kind shared by several stages
    (``review`` = ``structural_review`` + ``editorial_passes``) a supplied
    ``stage_type`` restricts resolution to versions whose Accept provenance
    names that stage, so approving ``editorial_passes`` records its *own*
    review version, never ``structural_review``'s. Kinds with a single owning
    stage are unaffected by the parameter.

    Novel scope is enforced by the artifact lookup, mirroring
    ``get_approved_artifact``. Pass an open ``session`` to reuse its
    connection/transaction; errors are not swallowed here because the caller
    is writing state (unlike the best-effort content read in
    ``get_approved_artifact``).
    """
    if novel_id is None or not kind:
        return None

    def _lookup(active: Session) -> int | None:
        scoped = stage_type is not None and len(KIND_OWNING_STAGES.get(kind, ())) > 1
        for artifact in reversed(_artifacts_of_kind(active, novel_id, kind)):
            if scoped:
                tagged = _stage_tagged_versions(active, artifact, stage_type)
                if tagged:
                    return tagged[0].id
                continue
            version = _explicitly_approved_version(active, artifact) or current_version(active, artifact.id)
            if version is not None and version.content:
                return version.id
        return None

    if session is not None:
        return _lookup(session)
    with Session(engine) as owned:
        return _lookup(owned)


def get_approved_artifact(novel_id: int | None, kind: str, *, session: Session | None = None) -> str | None:
    """Content of the approved artifact of ``kind`` for ``novel_id`` (or None).

    Owner scope follows the novel: only artifacts stored against this exact
    ``novel_id`` are considered, so a call can never read another novel's (and
    via the API, another owner's) content. When several artifacts share the
    kind, the most recently created one is resolved first. Pass an open
    ``session`` to reuse a connection; otherwise a short-lived session on the
    module engine is used.
    """
    version = resolve_approved_version(novel_id, kind, session=session)
    return version.content if version is not None else None


def resolve_approved_version(novel_id: int | None, kind: str, *, session: Session | None = None) -> ArtifactVersion | None:
    """The ``ArtifactVersion`` row ``get_approved_artifact`` resolves its content from.

    Same §4.5 resolution order and novel scoping, but the *version* is returned
    so the compact-context assembler (ADR-020, §4.8.2) can record which version
    (kind + version_number + origin + approval_status) fed the run. Best-effort
    like the content read: an unreachable database degrades to ``None`` when
    this call manages its own session.
    """
    if novel_id is None or not kind:
        return None

    def _lookup(active: Session) -> ArtifactVersion | None:
        for artifact in reversed(_artifacts_of_kind(active, novel_id, kind)):
            version = resolve_artifact_version(active, artifact)
            if version is not None and version.content:
                return version
        return None

    if session is not None:
        return _lookup(session)
    # A self-managed session against the default engine is a best-effort read
    # made while assembling *optional* agent context: an unreachable DB must
    # not hard-fail a run (it will surface at the run's own DB writes). A real
    # query bug still fails the explicit-session unit tests, which use a
    # working in-memory engine and assert a concrete return value.
    try:
        with Session(engine) as owned:
            return _lookup(owned)
    except SQLAlchemyError as exc:
        logger.warning("resolve_approved_version(novel_id=%s, kind=%s) degraded to None: %s", novel_id, kind, exc)
        return None
