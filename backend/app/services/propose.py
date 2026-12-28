"""Propose-first auto-instruction builder (ADR-013, docs/ARCHITECTURE.md §4.7.2).

``build_propose_instruction`` renders one deterministic, author-editable
instruction string for a stage from **owner/project data only**:

1. **Novel fields** — title always; genre/tone/themes/synopsis each only when
   present (synopsis truncated to a bounded length, NFR-007).
2. **Approved upstream artifacts** — a compact *context manifest* naming, not
   inlining, what is attached: `brief` ✓; `canon` ✓ (record count + names);
   `plan` ✓ (chapter-slot count + titles). The full bodies are NOT copied here;
   they reach the run via ``app.services.context.build_context_manifest`` at
   execution time (§4.5/§4.8.2). Naming-not-inlining keeps the prompt short and
   avoids embedding untrusted canon text into the user-editable field (NFR-006).
3. **Selected chapter** (draft/review stages only) — the slot's title, POV,
   tense, word target and goal/obstacle/outcome, plus whether the chapter's
   existing content is attached as manuscript context.
4. A **stage-appropriate imperative request** reflecting the mapped agent/mode.

The helper is a *pure read*: it never enqueues a job and never writes state
(REQ-031/039). Story content only reaches the text through fields the author
already produced; it is data and cannot grant tools (NFR-006).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import (
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
)
from app.services.artifacts import get_approved_artifact
from app.services.materialize import (
    canon_records_from_document,
    plan_grid_entries,
)
from app.services.workflow import STAGE_AGENT_MAP, STAGE_LABELS

# The synopsis excerpt is bounded so a long synopsis can't bloat the editable
# prompt (NFR-007).
_SYNOPSIS_LIMIT = 480

# Stages where the selected chapter is part of the instruction (§4.7.2 item 3).
_CHAPTER_STAGES = ("draft", "structural_review", "editorial_passes")

# Imperative request lines by (stage_type, mode-or-default). Falls back to the
# stage default via ``_STAGE_REQUESTS[stage_type]``.
_STAGE_REQUESTS: dict[str, dict[str, str]] = {
    "creative_brief": {
        "default": "Propose a creative brief for this novel, grounded in the fields above.",
    },
    "world_and_cast": {
        "default": "Propose world and cast records (places, factions, magic rules, characters, creatures) for this novel.",
    },
    "story_design": {
        "default": "Design the story plan for this novel as an ordered chapter grid with per-chapter POV, tense and word targets.",
    },
    "draft": {
        "brainstorm": "Brainstorm draft options for this chapter.",
        "continue": "Continue the prose from this chapter's existing content.",
        "draft": "Draft this chapter from the approved plan and canon.",
        "rewrite": "Rewrite this chapter per the instruction below.",
        "default": "Draft this chapter from the approved plan and canon.",
    },
    "structural_review": {
        "continuity": "Continuity-review this chapter against the approved brief, canon and plan.",
        "developmental": "Give a developmental review of this chapter (structure, pacing, stakes).",
        "default": "Continuity-review this chapter against the approved brief, canon and plan.",
    },
    "editorial_passes": {
        "line_copy": "Run a line-copy editing pass on this chapter.",
        "continuity": "Run a continuity editing pass on this chapter.",
        "default": "Run a line-copy editing pass on this chapter.",
    },
    "publication_preparation": {
        "default": "Prepare a publication-readiness checklist for this novel.",
    },
}


def _truncate(text: str, limit: int = _SYNOPSIS_LIMIT) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 1].rstrip() + "…"


def _chapter_names(session: Session, novel_id: int) -> tuple[int, list[str]]:
    rows = session.scalars(
        select(Chapter.title).where(Chapter.novel_id == novel_id).order_by(Chapter.chapter_number)
    )
    titles = [t for t in rows if t]
    return len(titles), titles


def _canon_manifest(session: Session, novel_id: int) -> tuple[int, list[str]]:
    """(count, names) across the typed canon stores (§4.7.5)."""
    names: list[str] = []
    count = 0
    for model in (Character, Creature, CanonRecord):
        rows = session.scalars(select(model.name).where(model.novel_id == novel_id))
        found = [n for n in rows if n]
        count += len(found)
        names.extend(found)
    return count, names


def _stage_request(stage_type: str, mode: str | None) -> str:
    requests = _STAGE_REQUESTS.get(stage_type, {})
    if mode and mode in requests:
        return requests[mode]
    return requests.get("default", f"Work the {STAGE_LABELS.get(stage_type, stage_type)} stage for this novel.")


def build_propose_instruction(
    novel_id: int,
    stage_type: str,
    mode: str | None = None,
    chapter_id: int | None = None,
    *,
    session: Session | None = None,
) -> str:
    """Assemble the author-editable Propose instruction for a stage.

    Pure read. Raises ``ValueError`` for an unknown stage type; a missing
    novel, chapter or a chapter that doesn't belong to the novel degrades
    gracefully (the instruction is still built from what exists) rather than
    touching another novel's data. Pass an open ``session`` to reuse its
    connection (the API route always does); otherwise a short-lived one is
    opened on the module engine.
    """
    if stage_type not in STAGE_AGENT_MAP:
        raise ValueError(f"Unknown stage '{stage_type}'.")

    def _build(active: Session) -> str:
        return _instruction_for(active, novel_id, stage_type, mode, chapter_id)

    if session is not None:
        return _build(session)
    from app.db.models import engine

    with Session(engine) as owned:
        return _build(owned)


def _instruction_for(
    session: Session,
    novel_id: int,
    stage_type: str,
    mode: str | None,
    chapter_id: int | None,
) -> str:
    novel = session.get(Novel, novel_id)
    lines: list[str] = []

    # 1. Novel fields.
    lines.append(f"# Novel: {novel.title}" if novel else "# Novel")
    if novel:
        if novel.genre:
            lines.append(f"- Genre: {novel.genre}")
        if novel.tone:
            lines.append(f"- Tone: {_truncate(novel.tone)}")
        if novel.themes:
            lines.append(f"- Themes: {_truncate(novel.themes)}")
        if novel.synopsis:
            lines.append(f"- Synopsis: {_truncate(novel.synopsis)}")

    # 2. Approved upstream artifacts (named, not inlined).
    manifest: list[str] = []
    if get_approved_artifact(novel_id, "brief", session=session):
        manifest.append("brief ✓")
    canon_content = get_approved_artifact(novel_id, "canon", session=session)
    canon_count, canon_names = _canon_manifest(session, novel_id)
    if not canon_count:
        # Fall back to the accepted document when typed rows lag (pre-accept
        # or direct-service seeds).
        records = canon_records_from_document(canon_content)
        canon_count = len(records)
        canon_names = [str(r.get("name")) for r in records if r.get("name")]
    if canon_content or canon_count:
        names = ", ".join(canon_names[:8]) if canon_names else "no named records"
        suffix = f" ({canon_count} record{'s' if canon_count != 1 else ''}: {names})"
        manifest.append(f"canon ✓{suffix}")
    plan_content = get_approved_artifact(novel_id, "plan", session=session)
    slot_count, slot_titles = _chapter_names(session, novel_id)
    if not slot_count:
        entries = plan_grid_entries(plan_content)
        slot_count = len(entries)
        slot_titles = [str(e.get("title")) for e in entries if isinstance(e, dict) and e.get("title")]
    if plan_content or slot_count:
        titles = ", ".join(slot_titles[:8]) if slot_titles else "no titled slots"
        suffix = f" ({slot_count} chapter slot{'s' if slot_count != 1 else ''}: {titles})"
        manifest.append(f"plan ✓{suffix}")
    if manifest:
        lines.append("")
        lines.append("Approved upstream (fed to the run as data): " + "; ".join(manifest) + ".")

    # 3. Selected chapter (draft/review stages only).
    if stage_type in _CHAPTER_STAGES and chapter_id is not None:
        chapter = session.get(Chapter, chapter_id)
        if chapter is not None and chapter.novel_id == novel_id:
            detail = [f"Chapter {chapter.chapter_number}: {chapter.title or 'Untitled'}"]
            if chapter.pov:
                detail.append(f"POV {chapter.pov}")
            if chapter.tense:
                detail.append(f"tense {chapter.tense}")
            if chapter.word_count_target:
                detail.append(f"target ~{chapter.word_count_target} words")
            if chapter.goal:
                detail.append(f"goal {chapter.goal}")
            if chapter.obstacle:
                detail.append(f"obstacle {chapter.obstacle}")
            if chapter.outcome:
                detail.append(f"outcome {chapter.outcome}")
            lines.append("")
            lines.append("Selected chapter — " + ", ".join(detail) + ".")
            if chapter.content and chapter.content.strip():
                lines.append("(Its existing manuscript content is attached as context.)")
            else:
                lines.append("(This chapter has no content yet.)")

    # 4. Stage-appropriate imperative request.
    lines.append("")
    lines.append(_stage_request(stage_type, mode))

    return "\n".join(lines).strip()
