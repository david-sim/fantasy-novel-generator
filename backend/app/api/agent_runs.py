import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.auth import get_current_user_id
from app.core.authz import require_owned
from app.core.queue import get_queue
from app.db.models import AgentRun, Chapter, Novel, engine

router = APIRouter(prefix="/api", tags=["agent-runs"])


class AgentRunRequest(BaseModel):
    agent_id: str
    instruction: str = ""
    mode: str | None = None
    selected_text: str | None = None
    # §4.7.2/§4.7.4 (REQ-040/041): scope a draft/review run to one chapter
    # slot; the worker forwards it to the chapter-aware agent tasks.
    chapter_id: int | None = None


class AgentRunResponse(BaseModel):
    run_id: str
    status: str


@router.post("/novels/{novel_id}/agent-runs", status_code=202)
def create_agent_run(novel_id: int, payload: AgentRunRequest, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        novel = require_owned(session, Novel, novel_id, owner_id)
        if payload.chapter_id is not None:
            chapter = session.get(Chapter, payload.chapter_id)
            if chapter is None or chapter.novel_id != novel.id:
                raise HTTPException(status_code=404, detail="Chapter not found for this novel.")
        run_id = str(uuid.uuid4())
        session.add(AgentRun(id=run_id, owner_id=owner_id, novel_id=novel_id, agent_id=payload.agent_id, mode=payload.mode, status="queued"))
        session.commit()
    get_queue().enqueue(
        "app.worker.run_agent_job",
        run_id=run_id,
        novel_id=novel_id,
        agent_id=payload.agent_id,
        mode=payload.mode,
        instruction=payload.instruction,
        selected_text=payload.selected_text,
        chapter_id=payload.chapter_id,
        job_timeout="20m",
    )
    return AgentRunResponse(run_id=run_id, status="queued")


@router.get("/agent-runs/{run_id}")
def get_agent_run(run_id: str, owner_id: str = Depends(get_current_user_id)):
    with Session(engine) as session:
        run = session.get(AgentRun, run_id)
        if run is None:
            raise HTTPException(status_code=404, detail="Run not found.")
        if run.owner_id != owner_id:
            raise HTTPException(status_code=403, detail="Not yours.")
        return {
            "run_id": run.id,
            "status": run.status,
            "agent_id": run.agent_id,
            "mode": run.mode,
            "result": run.result,
            "error_message": run.error_message,
            # ADR-020 (§4.8.2): the compact-context manifest the worker assembled
            # for this run — artifact versions, included/truncated/excluded
            # records, token counts vs caps, the degraded flag and the
            # author-visible exclusion note (REQ-026/REQ-045, NFR-015).
            "input_manifest": run.input_manifest,
        }
