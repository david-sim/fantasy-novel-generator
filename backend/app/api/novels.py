"""
REST API for novels and their chapters/characters/creatures/canon records.

Generation runs through the stage-based flow and the agent-runs API
(``POST /api/novels/{id}/agent-runs``); the legacy autonomous generate
pipeline was retired in favour of it.

All endpoints are scoped to the authenticated user (``owner_id`` = the
Supabase auth user id extracted from the request's JWT). A user can only
ever see or act on their own novels.

v0.4 (ARCH §4.7.4/§4.7.5) adds the chapter-slot CRUD (PATCH persists the
draft "Insert" per chapter — fixing the old local-only insert), typed
canon/character/creature CRUD for the left-nav content sections, and the
``canon_records`` list on ``NovelDetail``.
"""

from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import CanonRecord, Chapter, Character, Creature, Novel, engine
from app.services.chapters import chapter_payload
from app.services.export import (
    export_filename_stem,
    has_exportable_content,
    render_docx,
    render_markdown,
    render_pdf,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/novels", tags=["novels"])

# Official Office Open XML content type for a Word .docx container.
DOCX_MEDIA_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class NovelCreate(BaseModel):
    title: str
    genre: Optional[str] = None
    tone: Optional[str] = None
    themes: Optional[str] = None
    synopsis: Optional[str] = None


class NovelSummary(BaseModel):
    id: int
    title: str
    genre: Optional[str] = None
    tone: Optional[str] = None
    synopsis: Optional[str] = None
    chapter_count: int = 0

    model_config = {"from_attributes": True}


class ChapterOut(BaseModel):
    id: int
    chapter_number: int
    title: Optional[str] = None
    content: Optional[str] = None
    summary: Optional[str] = None
    # Slot fields (ADR-014) + server-derived status. ``status`` is populated
    # separately (not read from the Chapter row) via chapter_payload.
    pov: Optional[str] = None
    tense: Optional[str] = None
    word_count_target: Optional[int] = None
    goal: Optional[str] = None
    obstacle: Optional[str] = None
    outcome: Optional[str] = None
    status: str = "planned"

    model_config = {"from_attributes": True}


class CharacterOut(BaseModel):
    id: int
    name: str
    role: Optional[str] = None
    backstory: Optional[str] = None
    personality: Optional[str] = None
    abilities: Optional[str] = None
    arc_summary: Optional[str] = None

    model_config = {"from_attributes": True}


class CreatureOut(BaseModel):
    id: int
    name: str
    species_type: Optional[str] = None
    ecology: Optional[str] = None
    magical_traits: Optional[str] = None
    lore_description: Optional[str] = None

    model_config = {"from_attributes": True}


class CanonRecordOut(BaseModel):
    id: int
    record_type: str
    name: str
    content: Optional[str] = None
    status: str
    provenance: str
    artifact_version_id: Optional[int] = None

    model_config = {"from_attributes": True}


class NovelDetail(NovelSummary):
    chapters: list[ChapterOut] = []
    characters: list[CharacterOut] = []
    creatures: list[CreatureOut] = []
    canon_records: list[CanonRecordOut] = []


class ChapterUpsert(BaseModel):
    title: Optional[str] = None
    content: Optional[str] = None
    summary: Optional[str] = None
    pov: Optional[str] = None
    tense: Optional[str] = None
    word_count_target: Optional[int] = None
    goal: Optional[str] = None
    obstacle: Optional[str] = None
    outcome: Optional[str] = None


class ChapterCreate(ChapterUpsert):
    chapter_number: Optional[int] = None


class CharacterUpsert(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    backstory: Optional[str] = None
    personality: Optional[str] = None
    abilities: Optional[str] = None
    arc_summary: Optional[str] = None


class CharacterCreate(CharacterUpsert):
    name: str


class CreatureUpsert(BaseModel):
    name: Optional[str] = None
    species_type: Optional[str] = None
    ecology: Optional[str] = None
    magical_traits: Optional[str] = None
    lore_description: Optional[str] = None


class CreatureCreate(CreatureUpsert):
    name: str


class CanonRecordUpsert(BaseModel):
    record_type: Optional[str] = None
    name: Optional[str] = None
    content: Optional[str] = None
    status: Optional[str] = None


class CanonRecordCreate(CanonRecordUpsert):
    name: str
    record_type: str = "other"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _get_owned_novel(session: Session, novel_id: int, owner_id: str) -> Novel:
    return require_owned(session, Novel, novel_id, owner_id)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get("", response_model=list[NovelSummary])
def list_novels(owner_id: str = Depends(get_current_user_id)) -> list[NovelSummary]:
    """List every novel owned by the authenticated user, with its chapter count."""
    with Session(engine) as session:
        novels = (
            session.query(Novel)
            .options(selectinload(Novel.chapters))
            .filter(Novel.owner_id == owner_id)
            .order_by(Novel.created_at.desc())
            .all()
        )
        return [
            NovelSummary(
                id=novel.id,
                title=novel.title,
                genre=novel.genre,
                tone=novel.tone,
                synopsis=novel.synopsis,
                chapter_count=len(novel.chapters),
            )
            for novel in novels
        ]


@router.post("", response_model=NovelSummary, status_code=status.HTTP_201_CREATED)
def create_novel(
    payload: NovelCreate, owner_id: str = Depends(get_current_user_id)
) -> Novel:
    """Create a new novel owned by the authenticated user."""
    with Session(engine) as session:
        with session.begin():
            novel = Novel(owner_id=owner_id, **payload.model_dump())
            session.add(novel)
            session.flush()
            session.refresh(novel)
            session.expunge(novel)
        return novel


@router.get("/{novel_id}", response_model=NovelDetail)
def get_novel(
    novel_id: int, owner_id: str = Depends(get_current_user_id)
) -> NovelDetail:
    """Fetch a single novel with its chapters, characters, creatures and canon records.

    Chapters carry the §4.7.4 slot fields plus the server-derived ``status``
    (the frontend only labels it); ``canon_records`` is the §4.7.5 typed
    non-character/creature store feeding the World & Cast section.
    """
    with Session(engine) as session:
        novel = (
            session.query(Novel)
            .options(
                selectinload(Novel.chapters),
                selectinload(Novel.characters),
                selectinload(Novel.creatures),
                selectinload(Novel.canon_records),
            )
            .filter(Novel.id == novel_id)
            .first()
        )
        if novel is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Novel not found.")
        if novel.owner_id != owner_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your novel.")
        chapters = sorted(novel.chapters, key=lambda c: c.chapter_number)
        detail = NovelDetail(
            id=novel.id,
            title=novel.title,
            genre=novel.genre,
            tone=novel.tone,
            synopsis=novel.synopsis,
            chapter_count=len(chapters),
            chapters=[chapter_payload(session, novel.id, c) for c in chapters],
            characters=[CharacterOut.model_validate(c) for c in novel.characters],
            creatures=[CreatureOut.model_validate(c) for c in novel.creatures],
            canon_records=[CanonRecordOut.model_validate(r) for r in novel.canon_records],
        )
        return detail


# ---------------------------------------------------------------------------
# Chapter slots (ADR-014 / ARCH §4.7.4) — owner-scoped CRUD. PATCH persists
# per-chapter content/edits (the draft "Insert" fix); POST/DELETE manage slots.
# ---------------------------------------------------------------------------


def _owned_chapter(session: Session, novel_id: int, chapter_id: int) -> Chapter:
    chapter = session.get(Chapter, chapter_id)
    if chapter is None or chapter.novel_id != novel_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chapter not found.")
    return chapter


@router.get("/{novel_id}/chapters")
def list_chapters(novel_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        chapters = session.scalars(
            select(Chapter).where(Chapter.novel_id == novel_id).order_by(Chapter.chapter_number)
        ).all()
        return [chapter_payload(session, novel_id, c) for c in chapters]


@router.post("/{novel_id}/chapters", status_code=status.HTTP_201_CREATED)
def create_chapter(novel_id: int, payload: ChapterCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        data = payload.model_dump(exclude_unset=True)
        number = data.pop("chapter_number", None)
        if number is None:
            top = session.scalar(
                select(func.max(Chapter.chapter_number)).where(Chapter.novel_id == novel_id)
            )
            number = (top or 0) + 1
        elif session.scalar(
            select(Chapter).where(Chapter.novel_id == novel_id, Chapter.chapter_number == number)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Chapter {number} already exists for this novel.",
            )
        chapter = Chapter(novel_id=novel_id, chapter_number=number, **data)
        session.add(chapter)
        session.commit()
        session.refresh(chapter)
        return chapter_payload(session, novel_id, chapter)


@router.patch("/{novel_id}/chapters/{chapter_id}")
def update_chapter(
    novel_id: int,
    chapter_id: int,
    payload: ChapterUpsert,
    owner_id: str = Depends(get_current_user_id),
):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        chapter = _owned_chapter(session, novel_id, chapter_id)
        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(chapter, field, value)
        session.commit()
        session.refresh(chapter)
        return chapter_payload(session, novel_id, chapter)


@router.delete("/{novel_id}/chapters/{chapter_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_chapter(novel_id: int, chapter_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        chapter = _owned_chapter(session, novel_id, chapter_id)
        session.delete(chapter)
        session.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Typed canon CRUD (ADR-015 / ARCH §4.7.5) — characters, creatures and
# canon records surface the materialized rows in their left-nav sections.
# ---------------------------------------------------------------------------


def _owned_row(session: Session, model, row_id: int, novel_id: int, label: str):
    row = session.get(model, row_id)
    if row is None or row.novel_id != novel_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{label} not found.")
    return row


@router.post("/{novel_id}/characters", status_code=status.HTTP_201_CREATED)
def create_character(novel_id: int, payload: CharacterCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = Character(novel_id=novel_id, **payload.model_dump(exclude_unset=True))
        session.add(row)
        session.commit()
        session.refresh(row)
        return CharacterOut.model_validate(row)


@router.patch("/{novel_id}/characters/{character_id}")
def update_character(
    novel_id: int,
    character_id: int,
    payload: CharacterUpsert,
    owner_id: str = Depends(get_current_user_id),
):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, Character, character_id, novel_id, "Character")
        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        session.commit()
        session.refresh(row)
        return CharacterOut.model_validate(row)


@router.delete("/{novel_id}/characters/{character_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_character(novel_id: int, character_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, Character, character_id, novel_id, "Character")
        session.delete(row)
        session.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{novel_id}/creatures", status_code=status.HTTP_201_CREATED)
def create_creature(novel_id: int, payload: CreatureCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = Creature(novel_id=novel_id, **payload.model_dump(exclude_unset=True))
        session.add(row)
        session.commit()
        session.refresh(row)
        return CreatureOut.model_validate(row)


@router.patch("/{novel_id}/creatures/{creature_id}")
def update_creature(
    novel_id: int,
    creature_id: int,
    payload: CreatureUpsert,
    owner_id: str = Depends(get_current_user_id),
):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, Creature, creature_id, novel_id, "Creature")
        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        session.commit()
        session.refresh(row)
        return CreatureOut.model_validate(row)


@router.delete("/{novel_id}/creatures/{creature_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_creature(novel_id: int, creature_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, Creature, creature_id, novel_id, "Creature")
        session.delete(row)
        session.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{novel_id}/canon-records")
def list_canon_records(novel_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        rows = session.scalars(
            select(CanonRecord).where(CanonRecord.novel_id == novel_id).order_by(CanonRecord.id)
        ).all()
        return [CanonRecordOut.model_validate(r) for r in rows]


@router.post("/{novel_id}/canon-records", status_code=status.HTTP_201_CREATED)
def create_canon_record(novel_id: int, payload: CanonRecordCreate, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = CanonRecord(
            novel_id=novel_id,
            owner_id=owner_id,
            provenance="writer",
            **payload.model_dump(exclude_unset=True),
        )
        session.add(row)
        session.commit()
        session.refresh(row)
        return CanonRecordOut.model_validate(row)


@router.patch("/{novel_id}/canon-records/{record_id}")
def update_canon_record(
    novel_id: int,
    record_id: int,
    payload: CanonRecordUpsert,
    owner_id: str = Depends(get_current_user_id),
):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, CanonRecord, record_id, novel_id, "Canon record")
        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(row, field, value)
        session.commit()
        session.refresh(row)
        return CanonRecordOut.model_validate(row)


@router.delete("/{novel_id}/canon-records/{record_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_canon_record(novel_id: int, record_id: int, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        row = _owned_row(session, CanonRecord, record_id, novel_id, "Canon record")
        session.delete(row)
        session.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{novel_id}/export")
def export_novel(
    novel_id: int,
    format: str,  # noqa: A002 - "format" is the clearest query param name here
    owner_id: str = Depends(get_current_user_id),
) -> Response:
    """
    Export a completed novel as a downloadable Markdown, DOCX or PDF document.

    Phase 3: reuses the Phase 1 owner-only authorization dependency and the
    same content structure (title, ordered chapters, character/creature lore
    appendix) across formats — Markdown is serialized directly, DOCX is built
    in memory with python-docx, and PDF is rendered via Jinja2 -> WeasyPrint
    from the same data.
    """
    if format not in ("markdown", "docx", "pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported export format. Use 'markdown', 'docx' or 'pdf'.",
        )

    with Session(engine) as session:
        novel = (
            session.query(Novel)
            .options(
                selectinload(Novel.chapters),
                selectinload(Novel.characters),
                selectinload(Novel.creatures),
            )
            .filter(Novel.id == novel_id)
            .first()
        )
        if novel is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Novel not found.")
        if novel.owner_id != owner_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your novel.")

        if not has_exportable_content(novel):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "This novel has no completed chapters yet. Generate it "
                    "before exporting."
                ),
            )

        filename_stem = export_filename_stem(novel)

        if format == "markdown":
            body = render_markdown(novel)
            return Response(
                content=body,
                media_type="text/markdown",
                headers={
                    "Content-Disposition": f'attachment; filename="{filename_stem}.md"'
                },
            )

        if format == "docx":
            docx_bytes = render_docx(novel)
            return Response(
                content=docx_bytes,
                media_type=DOCX_MEDIA_TYPE,
                headers={
                    "Content-Disposition": f'attachment; filename="{filename_stem}.docx"'
                },
            )

        pdf_bytes = render_pdf(novel)
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{filename_stem}.pdf"'
            },
        )
