"""Propose-instruction read endpoint (ADR-013 / ARCHITECTURE §4.7.2).

``GET /api/novels/{novel_id}/propose-instruction?stage_type=&mode=&chapter_id=``
is a pure read: it enqueues nothing and writes nothing — submitting the
(editable) result remains the author's explicit ``POST /agent-runs`` action
(REQ-030/031/039). ``final_checks`` has no agent and no Propose.
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.db.models import Chapter, Novel, engine
from app.services.propose import build_propose_instruction
from app.services.workflow import STAGE_AGENT_MAP, STAGE_TYPES

router = APIRouter(prefix="/api/novels", tags=["propose"])


@router.get("/{novel_id}/propose-instruction")
def propose_instruction(
    novel_id: int,
    stage_type: str,
    mode: str | None = None,
    chapter_id: int | None = None,
    owner_id: str = Depends(get_current_user_id),
):
    """Build the auto instruction for Propose (owner-scoped, no side effects)."""
    with Session(engine) as session:
        require_owned(session, Novel, novel_id, owner_id)
        if stage_type not in STAGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown stage '{stage_type}'.",
            )
        binding = STAGE_AGENT_MAP[stage_type]
        if binding["agent_id"] is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Stage '{stage_type}' has no agent to propose with.",
            )
        if mode is not None and binding["modes"] and mode not in binding["modes"]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Mode '{mode}' is not offered by stage '{stage_type}' "
                    f"(expected one of: {', '.join(binding['modes'])})."
                ),
            )
        if chapter_id is not None:
            chapter = session.get(Chapter, chapter_id)
            if chapter is None or chapter.novel_id != novel_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Chapter not found for this novel.",
                )
        try:
            instruction = build_propose_instruction(
                novel_id, stage_type, mode=mode, chapter_id=chapter_id, session=session
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        return {"instruction": instruction}
