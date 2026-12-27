import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app.db.models import Artifact, Character, Chapter, Novel, WorkflowStage
from app.services.data_export import export_project
from app.services.deletion import delete_project


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    # Export and the ORM delete-cascade touch every novel-owned table, so create
    # all of them except lore_embedding: pgvector's Vector column has no SQLite
    # DDL compiler (and app.services.deletion skips it when it is absent).
    for table in Novel.metadata.sorted_tables:
        if table.name != "lore_embedding":
            table.create(engine)
    with Session(engine) as s:
        yield s


def test_export_project(session):
    novel = Novel(owner_id="u1", title="Test", genre="fantasy")
    session.add(novel)
    session.commit()
    session.refresh(novel)
    novel.chapters.append(Chapter(chapter_number=1, title="One", content="hello"))
    novel.characters.append(Character(name="Hero"))
    novel.artifacts.append(Artifact(owner_id="u1", kind="brief", current_version_number=1))
    session.commit()
    data = export_project(session, novel)
    assert data["title"] == "Test"
    assert data["chapters"][0]["title"] == "One"
    assert data["characters"][0]["name"] == "Hero"
    assert data["artifacts"][0]["kind"] == "brief"


def test_delete_project_cascades(session):
    novel = Novel(owner_id="u1", title="Test")
    session.add(novel)
    session.commit()
    session.refresh(novel)
    nid = novel.id
    novel.chapters.append(Chapter(chapter_number=1, title="One", content="x"))
    session.commit()
    result = delete_project(session, nid)
    assert result == {"deleted": 1, "novel_id": nid}
    assert session.get(Novel, nid) is None
    assert session.scalar(select(func.count()).select_from(Chapter).where(Chapter.novel_id == nid)) == 0
