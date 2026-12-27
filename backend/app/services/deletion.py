from __future__ import annotations

from sqlalchemy import delete, inspect
from sqlalchemy.orm import Session

from app.db.models import LoreEmbedding, Novel


def delete_project(session: Session, novel_id: int) -> dict:
    novel = session.get(Novel, novel_id)
    if novel is None:
        return {"deleted": 0, "novel_id": novel_id}
    table_names = inspect(session.bind).get_table_names()
    if "lore_embedding" in table_names:
        session.execute(delete(LoreEmbedding).where(LoreEmbedding.novel_id == novel_id))
    session.delete(novel)
    session.commit()
    return {"deleted": 1, "novel_id": novel_id}
