"""Server-side approve gating — the ``stage_ready`` predicate (ADR-016).

docs/ARCHITECTURE.md §4.7.3: a stage may only be approved once its *expected
artifact* exists, enforced in the API (a crafted approve request is refused,
not just a disabled button). ``stage_ready`` returns

    {"ready": bool, "artifact_kind": str | None, "missing": str | None}

where ``missing`` is the user-facing copy naming the missing artifact and how
to produce it. The predicate per stage:

    creative_brief           accepted ``brief`` version (non-empty content)
    world_and_cast           ``canon`` with >= 1 materialized record
                             (Character + Creature + CanonRecord rows)
    story_design             ``plan`` with >= 1 materialized chapter slot
    draft                    >= 1 Chapter row with authored content
    structural_review        a ``review`` version tagged
                             source_context.stage_type == "structural_review"
    editorial_passes         a ``review`` version tagged
                             source_context.stage_type == "editorial_passes"
    publication_preparation  accepted ``checklist`` version
    final_checks             ``final_review`` version recorded (author)

The two ``story_editor`` stages gate on *stage-tagged* review provenance so a
structural approval never satisfies editorial passes and vice-versa (REQ-035).
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import (
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Artifact,
    ArtifactVersion,
)
from app.services.artifacts import (
    KIND_OWNING_STAGES,
    resolve_approved_version_id,
    stage_kind,
)

# User-facing missing-artifact copy per stage — verbatim from
# docs/ARCHITECTURE.md §4.7.3 (the approve 409 `detail` and GET /stages
# `approve_blocker` share this single source).
MISSING_MESSAGES: dict[str, str] = {
    "creative_brief": (
        "No accepted brief yet. Ask the Brief Coach (Propose or Start), accept a brief, then Approve."
    ),
    "world_and_cast": (
        "No canon records yet. Run the World and Cast Builder (Propose or Start), Add at least one proposed record to canon, then Approve."
    ),
    "story_design": (
        "No chapter grid yet. Run the Story Architect (Propose or Start) and accept a plan with at least one chapter slot, then Approve."
    ),
    "draft": (
        "No drafted chapter yet. Select a chapter and use Draft (Propose or Start) to write it — or write a chapter yourself — then Approve."
    ),
    "structural_review": (
        "No accepted review findings yet. Run the Story Editor (continuity/developmental) and accept the findings, then Approve."
    ),
    "editorial_passes": (
        "No accepted copy-edit findings yet. Run the Story Editor (line_copy) and accept the findings, then Approve."
    ),
    "publication_preparation": (
        "No accepted checklist yet. Run the Publication Readiness Advisor and accept the checklist, then Approve."
    ),
    "final_checks": (
        "No final review recorded yet. Record your final review, then Approve."
    ),
}

# Machine-readable 409 code for the refused approve (ARCH §4.7.3).
EXPECTED_ARTIFACT_MISSING_CODE = "expected_artifact_missing"


def _count_non_empty(session: Session, column, *conditions) -> int:
    stmt = select(func.count()).select_from(column.__table__).where(*conditions)
    return int(session.scalar(stmt) or 0)


def canon_record_count(session: Session, novel_id: int) -> int:
    """Materialized typed canon records for the novel (§4.7.5 stores)."""
    return (
        _count_non_empty(session, Character, Character.novel_id == novel_id)
        + _count_non_empty(session, Creature, Creature.novel_id == novel_id)
        + _count_non_empty(session, CanonRecord, CanonRecord.novel_id == novel_id)
    )


def _has_typed_chapter_content(session: Session, novel_id: int) -> bool:
    """>= 1 Chapter row whose content holds non-whitespace text."""
    rows = session.scalars(select(Chapter.content).where(Chapter.novel_id == novel_id))
    return any(content and content.strip() for content in rows)


def tagged_review_version_id(session: Session, novel_id: int, stage_type: str) -> int | None:
    """Latest non-empty ``review`` version tagged to ``stage_type`` (ADR-016).

    Accept provenance records the owning stage in ``source_context``
    (``{run_id, stage_type}``); untagged legacy versions never satisfy the
    gate — there is no bypass path.
    """
    stmt = (
        select(ArtifactVersion)
        .join(Artifact, Artifact.id == ArtifactVersion.artifact_id)
        .where(Artifact.novel_id == novel_id, Artifact.kind == "review")
        .order_by(ArtifactVersion.artifact_id.desc(), ArtifactVersion.version_number.desc())
    )
    for version in session.scalars(stmt):
        if version.content and version.content.strip():
            context = version.source_context if isinstance(version.source_context, dict) else {}
            if context.get("stage_type") == stage_type:
                return version.id
    return None


def stage_ready(session: Session, novel_id: int, stage_type: str) -> dict:
    """The §4.7.3 approve gate for one stage. Pure read; never writes/enqueues."""
    missing = MISSING_MESSAGES.get(stage_type)
    if missing is None:
        return {"ready": False, "artifact_kind": stage_kind(stage_type), "missing": f"Unknown stage '{stage_type}'."}

    if stage_type == "creative_brief":
        ready = resolve_approved_version_id(novel_id, "brief", session=session) is not None
    elif stage_type == "world_and_cast":
        ready = canon_record_count(session, novel_id) >= 1
    elif stage_type == "story_design":
        ready = _count_non_empty(session, Chapter, Chapter.novel_id == novel_id) >= 1
    elif stage_type == "draft":
        ready = _has_typed_chapter_content(session, novel_id)
    elif stage_type in KIND_OWNING_STAGES.get("review", ()):
        ready = tagged_review_version_id(session, novel_id, stage_type) is not None
    elif stage_type in ("publication_preparation", "final_checks"):
        kind = "checklist" if stage_type == "publication_preparation" else "final_review"
        ready = resolve_approved_version_id(novel_id, kind, session=session) is not None
    else:  # defensive: a stage added without a predicate is never ready
        ready = False

    return {
        "ready": ready,
        "artifact_kind": stage_kind(stage_type),
        "missing": None if ready else missing,
    }
