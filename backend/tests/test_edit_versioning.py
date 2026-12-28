"""Editable + versioned outputs (ADR-021 / REQ-046–REQ-048, ARCH §4.8.3).

Covers the additive ``ArtifactVersion.change_summary`` column and the
``source_context.edited_from`` provenance on writer edits, the append-only
guarantee (no endpoint mutates a stored version's content), the
:func:`flag_edit_dependencies` owning-stage correction, and the idempotent
``ALTER TABLE`` back-fill in ``init_db``.
"""

import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.routing import APIRoute  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, inspect, select, text  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.api import artifacts as artifacts_api  # noqa: E402
from app.api import stages as stages_api  # noqa: E402
from app.core.auth import get_current_user_id  # noqa: E402
from app.db import init_db  # noqa: E402
from app.db.models import (  # noqa: E402
    AgentRun,
    Artifact,
    ArtifactVersion,
    Base,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    WorkflowStage,
)
from app.main import app  # noqa: E402
from app.services.versioning import (  # noqa: E402
    create_version,
    flag_edit_dependencies,
    list_versions,
    mark_needs_review,
    restore_version,
    snapshot,
)

client = TestClient(app)
OWNER = "edit-versioning-owner"

NOVEL_FIELDS = {
    "title": "The Drowned Court",
    "genre": "epic fantasy",
    "tone": "melancholy",
    "themes": "duty",
    "synopsis": "An heir returns.",
}


@pytest.fixture
def engine_(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    for table in (
        Novel.__table__,
        Chapter.__table__,
        Character.__table__,
        Creature.__table__,
        CanonRecord.__table__,
        Artifact.__table__,
        ArtifactVersion.__table__,
        WorkflowStage.__table__,
        AgentRun.__table__,
    ):
        table.create(engine)
    monkeypatch.setattr(artifacts_api, "engine", engine)
    monkeypatch.setattr(stages_api, "engine", engine)
    monkeypatch.setattr("app.services.artifacts.engine", engine)
    monkeypatch.setattr("app.db.models.engine", engine)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    yield engine
    app.dependency_overrides.pop(get_current_user_id, None)


@pytest.fixture
def session(engine_):
    with Session(engine_) as session:
        yield session


@pytest.fixture
def novel(session):
    row = Novel(owner_id=OWNER, **NOVEL_FIELDS)
    session.add(row)
    session.commit()
    session.refresh(row)
    return row.id


def _artifact(session, novel_id, kind):
    artifact = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind, current_version_number=0)
    session.add(artifact)
    session.commit()
    session.refresh(artifact)
    return artifact


def _stage(session, novel_id, stage_type, position, status="approved", approved_version_id=None):
    stage = WorkflowStage(
        novel_id=novel_id,
        stage_type=stage_type,
        position=position,
        status=status,
        approved_version_id=approved_version_id,
    )
    session.add(stage)
    session.commit()
    session.refresh(stage)
    return stage


# ---------------------------------------------------------------------------
# change_summary + edited_from provenance (service level)
# ---------------------------------------------------------------------------


def test_snapshot_records_change_summary(session, novel):
    artifact = _artifact(session, novel, "brief")
    version = snapshot(session, artifact.id, "brief v1", origin="writer", change_summary="Tightened the theme line.")
    assert version.change_summary == "Tightened the theme line."
    assert version.version_number == 1
    # Older columns keep their NULL default: additive, never back-filled.
    other = snapshot(session, artifact.id, "brief v2", origin="agent")
    assert other.change_summary is None
    assert session.get(ArtifactVersion, version.id).content == "brief v1"


def test_create_version_stamps_edited_from_for_writer_edits(session, novel):
    artifact = _artifact(session, novel, "brief")
    first = create_version(session, artifact.id, "seeded content", origin="agent")
    edited = create_version(
        session,
        artifact.id,
        "expanded tone and viewpoint",
        origin="writer",
        change_summary="Expanded tone and viewpoint; tightened theme.",
    )
    assert edited.version_number == 2
    assert edited.origin == "writer"
    assert edited.approval_status == "provisional"
    assert edited.change_summary == "Expanded tone and viewpoint; tightened theme."
    assert edited.source_context["edited_from"] == first.version_number


def test_create_version_keeps_agent_accepts_plain(session, novel):
    """An Accept (origin=agent) is not an edit: no ``edited_from`` stamp."""
    artifact = _artifact(session, novel, "canon")
    accepted = create_version(
        session, artifact.id, "canon document", origin="agent", source_context={"run_id": "r-1"}, stage_type="world_and_cast"
    )
    assert accepted.source_context == {"run_id": "r-1", "stage_type": "world_and_cast"}
    assert "edited_from" not in accepted.source_context


def test_create_version_respects_an_explicit_edited_from(session, novel):
    artifact = _artifact(session, novel, "plan")
    snapshot(session, artifact.id, "v1", origin="agent")
    snapshot(session, artifact.id, "v2", origin="agent")
    edited = create_version(
        session,
        artifact.id,
        "v3 edited from v1",
        origin="writer",
        source_context={"edited_from": 1},
    )
    assert edited.source_context["edited_from"] == 1


def test_restore_is_a_new_version_with_a_summary(session, novel):
    artifact = _artifact(session, novel, "brief")
    snapshot(session, artifact.id, "original", origin="agent")
    snapshot(session, artifact.id, "changed", origin="writer")
    restored = restore_version(session, artifact.id, 1, "Back to the original premise.")
    assert restored.version_number == 3
    assert restored.content == "original"
    assert restored.origin == "writer"
    assert restored.source_context == {"restored_from": 1}
    assert restored.change_summary == "Back to the original premise."
    # Historical rows are untouched (REQ-009/048).
    assert [v.content for v in list_versions(session, artifact.id)] == ["original", "changed", "original"]
    assert [v.version_number for v in list_versions(session, artifact.id)] == [1, 2, 3]


def test_first_writer_edit_has_no_edited_from(session, novel):
    artifact = _artifact(session, novel, "brief")
    version = create_version(session, artifact.id, "hand-written first brief", origin="writer")
    assert version.version_number == 1
    assert "edited_from" not in (version.source_context or {})


# ---------------------------------------------------------------------------
# flag_edit_dependencies (REQ-047, refines mark_needs_review)
# ---------------------------------------------------------------------------


def _statuses(session, novel_id):
    return {
        stage.stage_type: stage.status
        for stage in session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel_id).order_by(WorkflowStage.position))
    }


def test_flag_edit_dependencies_flags_owning_and_later_approved_stages(session, novel):
    """The correction REQ-047 asks for: an approved stage's own edit re-flags it."""
    _stage(session, novel, "creative_brief", 0, "approved")
    _stage(session, novel, "world_and_cast", 1, "approved")
    _stage(session, novel, "story_design", 2, "approved")
    _stage(session, novel, "draft", 3, "in_progress")

    flagged = flag_edit_dependencies(session, novel, "creative_brief")
    assert flagged == ["creative_brief", "world_and_cast", "story_design"]
    assert _statuses(session, novel) == {
        "creative_brief": "needs_review",
        "world_and_cast": "needs_review",
        "story_design": "needs_review",
        "draft": "in_progress",
    }


def test_mark_needs_review_still_leaves_the_source_stage(session, novel):
    """The legacy walk is unchanged: only *later* approved stages flip."""
    _stage(session, novel, "creative_brief", 0, "approved")
    _stage(session, novel, "world_and_cast", 1, "approved")
    assert mark_needs_review(session, novel, "creative_brief") == 1
    assert _statuses(session, novel)["creative_brief"] == "approved"
    assert _statuses(session, novel)["world_and_cast"] == "needs_review"


def test_flag_edit_dependencies_leaves_an_unapproved_owning_stage(session, novel):
    """Editing a draft-stage output must not pretend the stage was approved."""
    _stage(session, novel, "story_design", 2, "in_progress")
    _stage(session, novel, "draft", 3, "in_progress")
    assert flag_edit_dependencies(session, novel, "story_design") == []
    assert _statuses(session, novel) == {"story_design": "in_progress", "draft": "in_progress"}


def test_flag_edit_dependencies_never_rewrites_dependent_artifacts(session, novel):
    """Only stage flags change: version content and pinned approvals stay (REQ-032)."""
    brief = _artifact(session, novel, "brief")
    approved_version = snapshot(session, brief.id, "approved brief", origin="agent", approval_status="approved")
    _stage(session, novel, "creative_brief", 0, "approved", approved_version_id=approved_version.id)
    canon = _artifact(session, novel, "canon")
    later = snapshot(session, canon.id, "approved canon", origin="agent", approval_status="approved")
    _stage(session, novel, "world_and_cast", 1, "approved", approved_version_id=later.id)

    before = {v.id: (v.content, v.approval_status, v.version_number) for v in session.scalars(select(ArtifactVersion))}
    flag_edit_dependencies(session, novel, "creative_brief")
    session.expire_all()
    after = {v.id: (v.content, v.approval_status, v.version_number) for v in session.scalars(select(ArtifactVersion))}
    assert before == after
    stages = {s.stage_type: s for s in session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel))}
    assert stages["creative_brief"].status == "needs_review"
    assert stages["creative_brief"].approved_version_id == approved_version.id  # still pinned
    assert stages["world_and_cast"].approved_version_id == later.id


def test_flag_edit_dependencies_unknown_stage_is_a_no_op(session, novel):
    assert flag_edit_dependencies(session, novel, "not_a_stage") == []
    assert flag_edit_dependencies(session, 999, "creative_brief") == []


# ---------------------------------------------------------------------------
# HTTP surface: the pencil-save path
# ---------------------------------------------------------------------------


def test_pencil_save_posts_a_new_version_end_to_end(session, novel):
    artifact = _artifact(session, novel, "brief")
    accepted = snapshot(session, artifact.id, "Accepted brief content", origin="agent", source_context={"run_id": "r-1", "stage_type": "creative_brief"})
    _stage(session, novel, "creative_brief", 0, "approved", approved_version_id=accepted.id)
    _stage(session, novel, "world_and_cast", 1, "approved")

    response = client.post(
        f"/api/artifacts/{artifact.id}/versions",
        json={
            "content": "Edited brief content",
            "origin": "writer",
            "approval_status": "provisional",
            "stage_type": "creative_brief",
            "change_summary": "Expanded tone and viewpoint.",
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["version_number"] == 2
    assert body["change_summary"] == "Expanded tone and viewpoint."
    assert body["source_context"] == {"edited_from": 1, "stage_type": "creative_brief"}
    assert body["needs_review_stages"] == ["creative_brief", "world_and_cast"]

    versions = client.get(f"/api/artifacts/{artifact.id}/versions").json()
    assert [entry["version_number"] for entry in versions] == [1, 2]
    assert versions[0]["content"] == "Accepted brief content"  # byte-identical history
    assert versions[0]["change_summary"] is None
    assert versions[1]["change_summary"] == "Expanded tone and viewpoint."
    assert versions[1]["created_at"]
    stage_status = {s["stage_type"]: s["status"] for s in client.get(f"/api/novels/{novel}/stages").json()}
    assert stage_status["creative_brief"] == "needs_review"


def test_agent_accept_does_not_flag_stages(session, novel):
    artifact = _artifact(session, novel, "brief")
    approved = snapshot(session, artifact.id, "accepted", origin="agent")
    _stage(session, novel, "creative_brief", 0, "approved", approved_version_id=approved.id)
    response = client.post(
        f"/api/artifacts/{artifact.id}/versions",
        json={"content": "newer candidate", "origin": "agent", "source_context": {"run_id": "r-2", "stage_type": "creative_brief"}},
    )
    assert response.status_code == 201
    body = response.json()
    assert "needs_review_stages" not in body
    assert body["source_context"]["stage_type"] == "creative_brief"
    assert session.scalar(select(WorkflowStage).where(WorkflowStage.novel_id == novel)).status == "approved"


def test_restore_endpoint_creates_a_new_version_with_note(session, novel):
    artifact = _artifact(session, novel, "plan")
    snapshot(session, artifact.id, "plan v1", origin="agent")
    snapshot(session, artifact.id, "plan v2", origin="writer")
    response = client.post(
        f"/api/artifacts/{artifact.id}/versions/1/restore",
        json={"change_summary": "Revert to the first grid."},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["version_number"] == 3
    assert body["source_context"] == {"restored_from": 1}
    assert body["change_summary"] == "Revert to the first grid."
    rows = list_versions(session, artifact.id)
    assert [row.content for row in rows] == ["plan v1", "plan v2", "plan v1"]


def test_restore_on_an_approved_stage_flags_the_stage_and_its_dependents(session, novel):
    """D-T066-4 (REQ-048 + REQ-047): restoring is an author write.

    Copying an old version forward changes the artifact an approval describes, so
    the response must report the invalidated stages *and* move them: the approved
    owning stage plus every approved later stage go to ``needs_review``.
    """
    artifact = _artifact(session, novel, "brief")
    first = snapshot(
        session,
        artifact.id,
        "First accepted brief",
        origin="agent",
        approval_status="approved",
        source_context={"run_id": "r-1", "stage_type": "creative_brief"},
    )
    snapshot(
        session,
        artifact.id,
        "Second accepted brief",
        origin="agent",
        approval_status="approved",
        source_context={"run_id": "r-2", "stage_type": "creative_brief"},
    )
    _stage(session, novel, "creative_brief", 0, "approved", approved_version_id=first.id)
    _stage(session, novel, "world_and_cast", 1, "approved")
    _stage(session, novel, "story_design", 2, "approved")
    _stage(session, novel, "draft", 3, "in_progress")

    response = client.post(
        f"/api/artifacts/{artifact.id}/versions/1/restore",
        json={"change_summary": "Back to the first acceptance."},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    # The owning stage (from the §4.5 kind→stage table, since a restore carries no
    # stage_type of its own) comes first, then the approved dependents.
    assert body["needs_review_stages"] == ["creative_brief", "world_and_cast", "story_design"]
    assert body["version_number"] == 3
    assert body["source_context"] == {"restored_from": 1}

    # The flags really moved on the rows, not just in the response body.
    session.expire_all()
    assert _statuses(session, novel) == {
        "creative_brief": "needs_review",
        "world_and_cast": "needs_review",
        "story_design": "needs_review",
        "draft": "in_progress",
    }
    # ``GET /stages`` materialises the whole pipeline, so compare the stages this
    # test seeded: the three approved ones re-flagged, the in-progress one untouched.
    api_statuses = {s["stage_type"]: s["status"] for s in client.get(f"/api/novels/{novel}/stages").json()}
    assert {stage: api_statuses[stage] for stage in ("creative_brief", "world_and_cast", "story_design", "draft")} == {
        "creative_brief": "needs_review",
        "world_and_cast": "needs_review",
        "story_design": "needs_review",
        "draft": "in_progress",
    }

    # History is append-only: the restore is a copy, and the approval pins stand
    # until the author re-approves (REQ-032).
    rows = list_versions(session, artifact.id)
    assert [row.content for row in rows] == ["First accepted brief", "Second accepted brief", "First accepted brief"]
    assert [row.approval_status for row in rows] == ["approved", "approved", "provisional"]
    session.expire_all()
    stages = {s.stage_type: s for s in session.scalars(select(WorkflowStage).where(WorkflowStage.novel_id == novel))}
    assert stages["creative_brief"].approved_version_id == first.id


def test_restore_on_an_unapproved_stage_flags_nothing(session, novel):
    """Nothing to re-review yet: the owning stage is not ``approved``."""
    artifact = _artifact(session, novel, "brief")
    snapshot(session, artifact.id, "Drafted brief", origin="writer")
    _stage(session, novel, "creative_brief", 0, "in_progress")
    _stage(session, novel, "world_and_cast", 1, "locked")

    response = client.post(f"/api/artifacts/{artifact.id}/versions/1/restore")
    assert response.status_code == 200, response.text
    assert response.json()["needs_review_stages"] == []
    session.expire_all()
    assert _statuses(session, novel) == {"creative_brief": "in_progress", "world_and_cast": "locked"}


def test_no_route_mutates_a_version_in_place(session, novel):
    """REQ-009/047 guard: only POST (append) and GET (read) exist for versions."""
    paths = {path: operations for path, operations in app.openapi()["paths"].items() if "/versions" in path}
    assert paths, "the versions endpoints disappeared"
    for path, operations in paths.items():
        verbs = {verb.upper() for verb in operations}
        assert verbs <= {"GET", "POST"}, f"{path} exposes {verbs}"
    # And the service layer exposes no in-place content updater at all.
    import app.services.versioning as versioning

    assert not [name for name in dir(versioning) if name.startswith(("update_version", "edit_version", "set_content"))]


def test_writer_edit_of_a_kind_without_an_owning_stage_flags_nothing(session, novel):
    artifact = _artifact(session, novel, "style_sheet")
    snapshot(session, artifact.id, "voice: clear", origin="writer")
    response = client.post(
        f"/api/artifacts/{artifact.id}/versions",
        json={"content": "voice: clearer", "origin": "writer", "change_summary": "Tightened."},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["source_context"]["edited_from"] == 1
    assert body["needs_review_stages"] == []


# ---------------------------------------------------------------------------
# Additive schema back-fill (idempotent ALTERs)
# ---------------------------------------------------------------------------


def test_init_db_adds_the_new_columns_idempotently(monkeypatch):
    """A pre-ADR-021 database gains ``change_summary`` + ``input_manifest`` on init."""
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE chapter (id INTEGER PRIMARY KEY, novel_id INTEGER, chapter_number INTEGER)"))
        conn.execute(text("CREATE TABLE novel (id INTEGER PRIMARY KEY, title VARCHAR(255))"))
        conn.execute(
            text(
                "CREATE TABLE artifact_version (id INTEGER PRIMARY KEY, artifact_id INTEGER, version_number INTEGER,"
                " content TEXT, origin VARCHAR(50), approval_status VARCHAR(50), source_context JSON)"
            )
        )
        conn.execute(
            text(
                "CREATE TABLE agent_run (id VARCHAR(36) PRIMARY KEY, owner_id VARCHAR(255), novel_id INTEGER,"
                " agent_id VARCHAR(100), mode VARCHAR(100), status VARCHAR(50), result JSON, error_message TEXT)"
            )
        )

    monkeypatch.setattr(init_db, "engine", engine)
    init_db._run_column_migrations()
    columns = {row["name"] for row in inspect(engine).get_columns("artifact_version")}
    assert "change_summary" in columns
    run_columns = {row["name"] for row in inspect(engine).get_columns("agent_run")}
    assert "input_manifest" in run_columns

    # Running the migration twice must not raise (``ADD COLUMN IF NOT EXISTS``
    # is emulated by the existence check).
    init_db._run_column_migrations()
    assert {row["name"] for row in inspect(engine).get_columns("artifact_version")} == columns


def test_model_columns_match_the_migration():
    assert "change_summary" in {column.name for column in ArtifactVersion.__table__.columns}
    assert "input_manifest" in {column.name for column in AgentRun.__table__.columns}
    # ADR-019: no Q/A table sneaked in with the new columns.
    assert not any("qa" in name for name in Base.metadata.tables)
