"""Derived per-chapter status (docs/ARCHITECTURE.md §4.7.4, ADR-014).

The Chapter status is never stored — it is derived server-side here, the
single source of truth the API responses expose and the frontend only labels.

Values (REQ-037/027/040/041):

- ``planned``      — slot exists, no content, story-design approval pending;
- ``empty``        — slot exists, no content;
- ``drafted``      — has content;
- ``needs_review`` — has content, but an approved upstream (canon/plan)
  version was recorded after the chapter was last written (REQ-027 flag);
- ``approved``     — has content and the draft stage is approved.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.db.models import ArtifactVersion, Chapter

# Stages whose approval feeds chapters as "upstream" for the dependency flag.
_UPSTREAM_STAGE_TYPES = ("world_and_cast", "story_design")


def _stage_by_type(session: Session, novel_id: int) -> dict[str, str]:
    from app.services.workflow import list_stages

    return {s.stage_type: s for s in list_stages(session, novel_id)}


def _upstream_changed_since_draft(session: Session, novel_id: int, chapter: Chapter) -> bool:
    """True when an approved canon/plan version postdates the chapter's write."""
    if chapter.updated_at is None:
        return False
    stages = _stage_by_type(session, novel_id)
    for stage_type in _UPSTREAM_STAGE_TYPES:
        stage = stages.get(stage_type)
        if stage is None or stage.status != "approved" or stage.approved_version_id is None:
            continue
        version = session.get(ArtifactVersion, stage.approved_version_id)
        if (
            version is not None
            and version.created_at is not None
            and version.created_at > chapter.updated_at
        ):
            return True
    return False


def derive_chapter_status(session: Session, novel_id: int, chapter: Chapter) -> str:
    """Derive the chapter's UI status (never stored on the row)."""
    stages = _stage_by_type(session, novel_id)
    has_content = bool(chapter.content and chapter.content.strip())
    if not has_content:
        story_design = stages.get("story_design")
        if story_design is None or story_design.status != "approved":
            return "planned"
        return "empty"
    if _upstream_changed_since_draft(session, novel_id, chapter):
        return "needs_review"
    draft = stages.get("draft")
    if draft is not None and draft.status == "approved":
        return "approved"
    return "drafted"


def chapter_payload(session: Session, novel_id: int, chapter: Chapter) -> dict:
    """The ChapterOut-shaped dict for a chapter, including derived status."""
    return {
        "id": chapter.id,
        "chapter_number": chapter.chapter_number,
        "title": chapter.title,
        "content": chapter.content,
        "summary": chapter.summary,
        "pov": chapter.pov,
        "tense": chapter.tense,
        "word_count_target": chapter.word_count_target,
        "goal": chapter.goal,
        "obstacle": chapter.obstacle,
        "outcome": chapter.outcome,
        "beat_outline": chapter.beat_outline,
        "status": derive_chapter_status(session, novel_id, chapter),
    }
