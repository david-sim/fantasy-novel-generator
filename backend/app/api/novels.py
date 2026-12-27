"""
REST API for novels and their chapters/characters/creatures.

Generation runs through the stage-based flow and the agent-runs API
(``POST /api/novels/{id}/agent-runs``); the legacy autonomous generate
pipeline was retired in favour of it.

All endpoints are scoped to the authenticated user (``owner_id`` = the
Supabase auth user id extracted from the request's JWT). A user can only
ever see or act on their own novels.
"""

from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session, selectinload

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Chapter, Character, Creature, Novel, engine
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

    model_config = {"from_attributes": True}


class CharacterOut(BaseModel):
    id: int
    name: str
    role: Optional[str] = None
    backstory: Optional[str] = None
    arc_summary: Optional[str] = None

    model_config = {"from_attributes": True}


class CreatureOut(BaseModel):
    id: int
    name: str
    species_type: Optional[str] = None
    lore_description: Optional[str] = None

    model_config = {"from_attributes": True}


class NovelDetail(NovelSummary):
    chapters: list[ChapterOut] = []
    characters: list[CharacterOut] = []
    creatures: list[CreatureOut] = []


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
) -> Novel:
    """Fetch a single novel with its chapters, characters, and creatures."""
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
        session.expunge_all()
        return novel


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
