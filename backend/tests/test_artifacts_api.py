"""Accept→persist→retrieve tests (ADR-012, docs/ARCHITECTURE.md §4.5).

Covers:
- ``ARTIFACT_KINDS`` carries the new ``canon``/``plan``/``final_review`` kinds;
- ``GET /api/artifacts/{id}/versions`` returns ``content`` (+ ``source_context``)
  alongside the existing metadata;
- ``get_approved_artifact`` resolution order (approved stage version →
  explicitly approved version → current version → None), novel-scoped;
- ``tasks.py`` populating ``approved_brief``/``approved_canon``/``approved_plan``
  into the agent inputs from the persisted artifacts.
"""

import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.agents import tasks  # noqa: E402
from app.api import artifacts as artifacts_api  # noqa: E402
from app.api import stages as stages_api  # noqa: E402
from app.core.auth import get_current_user_id  # noqa: E402
from app.db.models import (  # noqa: E402
    ARTIFACT_KINDS,
    Artifact,
    ArtifactVersion,
    CanonRecord,
    Chapter,
    Character,
    Creature,
    Novel,
    Series,
    WorkflowStage,
)
from app.main import app  # noqa: E402
from app.services.artifacts import (  # noqa: E402
    get_approved_artifact,
    resolve_approved_version_id,
    stage_kind,
)
from app.services.versioning import snapshot  # noqa: E402

client = TestClient(app)

OWNER = "artifacts-api-owner"


@pytest.fixture
def studio_engine(monkeypatch):
    """Isolated in-memory SQLite shared by the artifacts API and the service.

    StaticPool + check_same_thread=False keeps the single connection usable
    across the TestClient's worker threads. Both the API router module and
    ``app.services.artifacts`` are patched to use it, so an "Accept" through
    the API is immediately visible to server-side retrieval.
    """
    engine = create_engine(
        "sqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    for table in (
        Series.__table__,
        Novel.__table__,
        Chapter.__table__,
        Character.__table__,
        Creature.__table__,
        CanonRecord.__table__,
        Artifact.__table__,
        ArtifactVersion.__table__,
        WorkflowStage.__table__,
    ):
        table.create(engine)
    monkeypatch.setattr(artifacts_api, "engine", engine)
    monkeypatch.setattr(stages_api, "engine", engine)
    monkeypatch.setattr("app.services.artifacts.engine", engine)
    app.dependency_overrides[get_current_user_id] = lambda: OWNER
    yield engine
    app.dependency_overrides.pop(get_current_user_id, None)


@pytest.fixture
def novel_id(studio_engine):
    with Session(studio_engine) as session:
        novel = Novel(owner_id=OWNER, title="Test Novel")
        session.add(novel)
        session.commit()
        session.refresh(novel)
        return novel.id


def _artifact(session, novel_id, kind):
    a = Artifact(owner_id=OWNER, novel_id=novel_id, kind=kind, current_version_number=0)
    session.add(a)
    session.commit()
    session.refresh(a)
    return a


def _stage(session, novel_id, stage_type, position, status="approved", approved_version_id=None):
    s = WorkflowStage(novel_id=novel_id, stage_type=stage_type, position=position, status=status, approved_version_id=approved_version_id)
    session.add(s)
    session.commit()
    session.refresh(s)
    return s


# ---------------------------------------------------------------------------
# Kinds contract
# ---------------------------------------------------------------------------


def test_artifact_kinds_includes_new_persist_targets():
    assert {"canon", "plan", "final_review"} <= set(ARTIFACT_KINDS)
    # Existing kinds are preserved.
    assert {"brief", "world", "character", "outline", "chapter", "scene", "review", "style_sheet", "checklist", "manuscript"} <= set(ARTIFACT_KINDS)


# ---------------------------------------------------------------------------
# Versions endpoint returns content
# ---------------------------------------------------------------------------


def test_versions_endpoint_returns_content_and_source_context(novel_id):
    created = client.post(f"/api/novels/{novel_id}/artifacts", json={"kind": "canon"})
    assert created.status_code == 201, created.text
    artifact_id = created.json()["id"]

    accepted = client.post(
        f"/api/artifacts/{artifact_id}/versions",
        json={
            "content": "The canon document",
            "origin": "agent",
            "approval_status": "provisional",
            "source_context": {"run_id": "run-42"},
        },
    )
    assert accepted.status_code == 201, accepted.text

    response = client.get(f"/api/artifacts/{artifact_id}/versions")
    assert response.status_code == 200, response.text
    assert response.json() == [
        {
            "version_number": 1,
            "origin": "agent",
            "approval_status": "provisional",
            "content": "The canon document",
            "source_context": {"run_id": "run-42"},
        }
    ]


def test_versions_endpoint_owner_scoped(novel_id, studio_engine):
    with Session(studio_engine) as session:
        other_artifact = _artifact(session, novel_id, "brief")
        snapshot(session, other_artifact.id, "mine", origin="writer")
        artifact_id = other_artifact.id
    app.dependency_overrides[get_current_user_id] = lambda: "someone-else"
    response = client.get(f"/api/artifacts/{artifact_id}/versions")
    assert response.status_code == 403


def test_new_kinds_accepted_via_api(novel_id):
    for kind in ("canon", "plan", "final_review"):
        response = client.post(f"/api/novels/{novel_id}/artifacts", json={"kind": kind})
        assert response.status_code == 201, (kind, response.text)
        assert response.json()["kind"] == kind


# ---------------------------------------------------------------------------
# get_approved_artifact resolution
# ---------------------------------------------------------------------------


def test_get_approved_artifact_none_without_artifact(novel_id, studio_engine):
    with Session(studio_engine) as session:
        assert get_approved_artifact(novel_id, "brief", session=session) is None
        assert get_approved_artifact(None, "brief", session=session) is None


def test_get_approved_artifact_resolves_stage_approved_version(novel_id, studio_engine):
    """The version recorded by stage approval wins over the current version."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "brief")
        approved = snapshot(session, a.id, "approved brief", origin="agent")
        snapshot(session, a.id, "newer unapproved edit", origin="writer")  # current, not approved
        _stage(session, novel_id, "creative_brief", 0, "approved", approved_version_id=approved.id)
        assert get_approved_artifact(novel_id, "brief", session=session) == "approved brief"


def test_get_approved_artifact_tolerates_version_number_pointer(novel_id, studio_engine):
    """approved_version_id stored as a per-artifact version number still resolves."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "canon")
        v1 = snapshot(session, a.id, "v1", origin="agent")
        snapshot(session, a.id, "v2", origin="writer")
        _stage(session, novel_id, "world_and_cast", 1, "approved", approved_version_id=v1.version_number)
        assert get_approved_artifact(novel_id, "canon", session=session) == "v1"


def test_get_approved_artifact_falls_back_to_explicitly_approved_version(novel_id, studio_engine):
    """No stage pointer, but a version marked approved outranks the current one."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "plan")
        snapshot(session, a.id, "plan v1", origin="agent")
        approved = snapshot(session, a.id, "plan v2 approved", origin="writer", approval_status="approved")
        snapshot(session, a.id, "plan v3 draft", origin="writer")
        approved_refetch = session.get(ArtifactVersion, approved.id)
        assert approved_refetch.approval_status == "approved"
        assert get_approved_artifact(novel_id, "plan", session=session) == "plan v2 approved"


def test_get_approved_artifact_falls_back_to_current_version(novel_id, studio_engine):
    """Accepted-but-not-yet-approved artifacts resolve to their current version."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "canon")
        snapshot(session, a.id, "canon v1", origin="agent")
        snapshot(session, a.id, "canon v2", origin="writer")
        _stage(session, novel_id, "world_and_cast", 1, "in_progress", approved_version_id=None)
        assert get_approved_artifact(novel_id, "canon", session=session) == "canon v2"


def test_get_approved_artifact_is_novel_scoped(studio_engine):
    """No cross-novel leakage, even when ids point at another novel's version."""
    with Session(studio_engine) as session:
        novel_a = Novel(owner_id=OWNER, title="A")
        novel_b = Novel(owner_id=OWNER, title="B")
        session.add_all([novel_a, novel_b])
        session.commit()
        a_brief = _artifact(session, novel_a.id, "brief")
        v_a = snapshot(session, a_brief.id, "brief of A", origin="agent")
        # Novel B has no brief artifact; its stage pointer even references A's
        # version row — resolution must not cross the novel boundary.
        _stage(session, novel_b.id, "creative_brief", 0, "approved", approved_version_id=v_a.id)
        assert get_approved_artifact(novel_a.id, "brief", session=session) == "brief of A"
        assert get_approved_artifact(novel_b.id, "brief", session=session) is None


def test_get_approved_artifact_default_session_path(novel_id, studio_engine):
    """Without an explicit session the helper opens one on the module engine."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "checklist")
        snapshot(session, a.id, "checklist content", origin="agent")
    assert get_approved_artifact(novel_id, "checklist") == "checklist content"


# ---------------------------------------------------------------------------
# tasks.py input population (retrieve feeds forward)
# ---------------------------------------------------------------------------


def _capture_invoke():
    captured = {}

    def invoke(payload):
        captured.update(payload)
        return {"result": {"ok": True}, "usage": {}}

    return invoke, captured


@pytest.fixture
def approved_db(studio_engine, novel_id, monkeypatch):
    """Accept brief/canon/plan + approve the owning stages; no vector retrieval."""
    monkeypatch.setattr(tasks, "retrieve", lambda *args, **kwargs: [])
    with Session(studio_engine) as session:
        brief = _artifact(session, novel_id, "brief")
        brief_v = snapshot(session, brief.id, "APPROVED-BRIEF", origin="agent")
        _stage(session, novel_id, "creative_brief", 0, "approved", approved_version_id=brief_v.id)
        canon = _artifact(session, novel_id, "canon")
        canon_v = snapshot(session, canon.id, "APPROVED-CANON", origin="agent")
        _stage(session, novel_id, "world_and_cast", 1, "approved", approved_version_id=canon_v.id)
        plan = _artifact(session, novel_id, "plan")
        plan_v = snapshot(session, plan.id, "APPROVED-PLAN", origin="agent")
        _stage(session, novel_id, "story_design", 2, "approved", approved_version_id=plan_v.id)
    return novel_id


def test_world_and_cast_builder_gets_approved_brief(approved_db):
    invoke, captured = _capture_invoke()
    tasks.world_and_cast_builder("propose the world", novel_id=approved_db, invoke=invoke)
    assert captured["inputs"]["approved_brief"] == "APPROVED-BRIEF"
    assert "approved_canon" not in captured["inputs"]
    assert "approved_plan" not in captured["inputs"]


def test_story_architect_gets_approved_brief_and_canon(approved_db):
    invoke, captured = _capture_invoke()
    tasks.story_architect("design the story", novel_id=approved_db, invoke=invoke)
    assert captured["inputs"]["approved_brief"] == "APPROVED-BRIEF"
    assert captured["inputs"]["approved_canon"] == "APPROVED-CANON"
    assert "approved_plan" not in captured["inputs"]


def test_drafting_partner_gets_all_approved_inputs(approved_db):
    invoke, captured = _capture_invoke()
    tasks.drafting_partner("write chapter one", novel_id=approved_db, mode="draft", invoke=invoke)
    assert captured["inputs"]["approved_brief"] == "APPROVED-BRIEF"
    assert captured["inputs"]["approved_canon"] == "APPROVED-CANON"
    assert captured["inputs"]["approved_plan"] == "APPROVED-PLAN"


def test_story_editor_gets_all_approved_inputs(approved_db):
    invoke, captured = _capture_invoke()
    tasks.story_editor("continuity pass", novel_id=approved_db, mode="continuity", invoke=invoke)
    assert captured["inputs"]["approved_brief"] == "APPROVED-BRIEF"
    assert captured["inputs"]["approved_canon"] == "APPROVED-CANON"
    assert captured["inputs"]["approved_plan"] == "APPROVED-PLAN"


def test_approved_inputs_omitted_without_novel_or_content(studio_engine, novel_id, monkeypatch):
    """novel_id=None resolves nothing; empty artifacts omit the keys entirely."""
    monkeypatch.setattr(tasks, "retrieve", lambda *args, **kwargs: [])
    invoke, captured = _capture_invoke()
    tasks.story_architect("plan", invoke=invoke)  # no novel_id
    assert "approved_brief" not in captured["inputs"]
    assert "approved_canon" not in captured["inputs"]

    invoke, captured = _capture_invoke()
    tasks.story_architect("plan", novel_id=novel_id, invoke=invoke)  # nothing persisted yet
    assert "approved_brief" not in captured["inputs"]


def test_accept_through_api_then_retrieve_in_next_agent(novel_id, studio_engine, monkeypatch):
    """Full accept→persist→approve→retrieve loop through the real endpoints."""
    monkeypatch.setattr(tasks, "retrieve", lambda *args, **kwargs: [])
    created = client.post(f"/api/novels/{novel_id}/artifacts", json={"kind": "canon"})
    assert created.status_code == 201
    artifact_id = created.json()["id"]
    accepted = client.post(
        f"/api/artifacts/{artifact_id}/versions",
        json={"content": "Accepted canon text", "origin": "agent", "approval_status": "provisional", "source_context": {"run_id": "r-1"}},
    )
    assert accepted.status_code == 201
    version_id = accepted.json()["id"]
    with Session(studio_engine) as session:
        stage = session.query(WorkflowStage).filter_by(novel_id=novel_id, stage_type="world_and_cast").first()
        if stage is None:
            stage = _stage(session, novel_id, "world_and_cast", 1, "approved", approved_version_id=version_id)
        else:
            stage.status = "approved"
            stage.approved_version_id = version_id
            session.commit()

    invoke, captured = _capture_invoke()
    tasks.drafting_partner("continue", novel_id=novel_id, invoke=invoke)
    assert captured["inputs"]["approved_canon"] == "Accepted canon text"
    # Approved content, not instructions: it arrives as a plain data string.
    assert isinstance(captured["inputs"]["approved_canon"], str)


# ---------------------------------------------------------------------------
# ADR-012 approve→approved_version_id wiring (§4.5 step 2, closes the loop)
# ---------------------------------------------------------------------------


def test_stage_kind_reverse_mapping():
    """Every pipeline stage maps to its §4.5 accept kind."""
    assert stage_kind("creative_brief") == "brief"
    assert stage_kind("world_and_cast") == "canon"
    assert stage_kind("story_design") == "plan"
    assert stage_kind("draft") == "manuscript"
    assert stage_kind("structural_review") == "review"
    assert stage_kind("editorial_passes") == "review"
    assert stage_kind("publication_preparation") == "checklist"
    assert stage_kind("final_checks") == "final_review"
    assert stage_kind("not_a_stage") is None


def test_resolve_approved_version_id_prefers_explicit_then_current(novel_id, studio_engine):
    """Recording helper: explicitly approved version wins, else the current one."""
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "canon")
        snapshot(session, a.id, "v1 accepted", origin="agent")
        approved = snapshot(session, a.id, "v2 approved", origin="writer", approval_status="approved")
        snapshot(session, a.id, "v3 wip", origin="writer")
        assert resolve_approved_version_id(novel_id, "canon", session=session) == approved.id
        # Nothing of the kind / missing inputs resolve to None.
        assert resolve_approved_version_id(novel_id, "plan", session=session) is None
        assert resolve_approved_version_id(None, "canon", session=session) is None
        assert resolve_approved_version_id(novel_id, None, session=session) is None


def test_resolve_approved_version_id_ignores_other_stage_pointers(novel_id, studio_engine):
    """Recording resolves THIS stage's accepted version, not a predecessor's pointer.

    A stage pointer can only belong to another owning stage (e.g.
    ``structural_review`` while recording for ``editorial_passes``) and must
    not hijack the recording — the current working version is the answer.
    """
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "review")
        earlier = snapshot(session, a.id, "structural findings", origin="agent")
        current = snapshot(session, a.id, "line-copy suggestions", origin="agent")
        _stage(session, novel_id, "structural_review", 4, "approved", approved_version_id=earlier.id)
        assert resolve_approved_version_id(novel_id, "review", session=session) == current.id


def test_resolve_approved_version_id_default_session_path(novel_id, studio_engine):
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "checklist")
        v = snapshot(session, a.id, "checklist body", origin="agent")
    assert resolve_approved_version_id(novel_id, "checklist") == v.id


def test_approve_endpoint_records_accepted_version_end_to_end(novel_id):
    """§4.5 walkthrough rows 2→3: Accept persists, Approve records, retrieval follows."""
    created = client.post(f"/api/novels/{novel_id}/artifacts", json={"kind": "brief"})
    assert created.status_code == 201
    artifact_id = created.json()["id"]
    accepted = client.post(
        f"/api/artifacts/{artifact_id}/versions",
        json={"content": "The accepted brief", "origin": "agent", "approval_status": "provisional", "source_context": {"run_id": "r-7"}},
    )
    assert accepted.status_code == 201
    version_id = accepted.json()["id"]

    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 200, response.text

    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{novel_id}/stages").json()}
    assert stages["creative_brief"]["status"] == "approved"
    assert stages["creative_brief"]["approved_version_id"] == version_id
    assert stages["world_and_cast"]["status"] == "in_progress"
    # The loop is closed: retrieval now resolves via the recorded pointer.
    assert get_approved_artifact(novel_id, "brief") == "The accepted brief"


def test_approve_endpoint_without_accept_is_gated(novel_id):
    """ADR-016 (REQ-038): approve without the expected artifact is refused 409.

    The response carries the named missing-artifact copy as ``detail`` plus
    machine-readable ``code``/``artifact_kind``/``missing``, and the state
    machine is left untouched (no bypass path).
    """
    response = client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve")
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "expected_artifact_missing"
    assert body["artifact_kind"] == "brief"
    assert "No accepted brief yet" in body["detail"]
    assert body["missing"] == body["detail"]
    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{novel_id}/stages").json()}
    assert stages["creative_brief"]["status"] == "in_progress"
    assert stages["creative_brief"]["approve_ready"] is False
    assert stages["world_and_cast"]["status"] == "locked"


def test_approve_endpoint_explicit_pointer_is_respected(novel_id, studio_engine):
    """Additive body field pins the pointer instead of server resolution."""
    with Session(studio_engine) as session:
        brief = _artifact(session, novel_id, "brief")
        snapshot(session, brief.id, "accepted brief", origin="agent")
        a = _artifact(session, novel_id, "canon")
        pinned = snapshot(session, a.id, "pinned canon", origin="agent")
        pinned_id = pinned.id
        snapshot(session, a.id, "newer canon", origin="writer")
        # The world_and_cast gate counts materialized typed records (§4.7.3).
        session.add(Character(novel_id=novel_id, name="Kael"))
        session.commit()
    assert client.post(f"/api/novels/{novel_id}/stages/creative_brief/approve").status_code == 200
    response = client.post(
        f"/api/novels/{novel_id}/stages/world_and_cast/approve",
        json={"approved_version_id": pinned_id},
    )
    assert response.status_code == 200, response.text
    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{novel_id}/stages").json()}
    assert stages["world_and_cast"]["approved_version_id"] == pinned_id


def test_approve_endpoint_rejects_foreign_pointer(novel_id, studio_engine):
    """An explicit pointer must be an ArtifactVersion of this novel, else 404 + no state change."""
    with Session(studio_engine) as session:
        brief = _artifact(session, novel_id, "brief")
        snapshot(session, brief.id, "accepted brief", origin="agent")
        other = Novel(owner_id=OWNER, title="Other Novel")
        session.add(other)
        session.commit()
        foreign_artifact = _artifact(session, other.id, "brief")
        foreign_version = snapshot(session, foreign_artifact.id, "other novel's brief", origin="agent")
    response = client.post(
        f"/api/novels/{novel_id}/stages/creative_brief/approve",
        json={"approved_version_id": foreign_version.id},
    )
    assert response.status_code == 404
    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{novel_id}/stages").json()}
    assert stages["creative_brief"]["status"] == "in_progress"  # refused before approval


def test_approve_endpoint_review_pair_records_own_versions(novel_id, studio_engine):
    """Both story_editor stages record their own accepted review version (§4.5 rows 9).

    ADR-016: the ``review`` kind is shared, so recording is scoped by the
    Accept provenance ``source_context.stage_type`` — approving
    ``editorial_passes`` never reuses ``structural_review``'s version.
    """
    with Session(studio_engine) as session:
        a = _artifact(session, novel_id, "review")
        artifact_id = a.id
        v1 = snapshot(session, artifact_id, "structural findings", origin="agent",
                      source_context={"run_id": "r-1", "stage_type": "structural_review"})
        v1_id = v1.id
    # Seed the earlier stages' gate artifacts.
    with Session(studio_engine) as session:
        brief = _artifact(session, novel_id, "brief")
        snapshot(session, brief.id, "accepted brief", origin="agent")
        session.add(Character(novel_id=novel_id, name="Kael"))
        session.add(Chapter(novel_id=novel_id, chapter_number=1, title="One", content="Drafted prose."))
        session.commit()
    for stage_type in ("creative_brief", "world_and_cast", "story_design", "draft"):
        assert client.post(f"/api/novels/{novel_id}/stages/{stage_type}/approve").status_code == 200
    assert client.post(f"/api/novels/{novel_id}/stages/structural_review/approve").status_code == 200
    # Approving editorial_passes is NOT satisfied by structural_review's
    # tagged findings — the gate refuses until an editorial-tagged Accept exists.
    refused = client.post(f"/api/novels/{novel_id}/stages/editorial_passes/approve")
    assert refused.status_code == 409
    assert refused.json()["code"] == "expected_artifact_missing"
    with Session(studio_engine) as session:
        v2 = snapshot(session, artifact_id, "line-copy suggestions", origin="agent",
                      source_context={"run_id": "r-2", "stage_type": "editorial_passes"})
        v2_id = v2.id
    assert client.post(f"/api/novels/{novel_id}/stages/editorial_passes/approve").status_code == 200

    stages = {s["stage_type"]: s for s in client.get(f"/api/novels/{novel_id}/stages").json()}
    assert stages["structural_review"]["approved_version_id"] == v1_id
    assert stages["editorial_passes"]["approved_version_id"] == v2_id
    # Retrieval rule 1 is deterministic: with two approved owning stages it
    # follows the earliest by position (§4.5 never names "latest"). `review` is
    # record-only — the §4.5 table feeds no approved_review into any agent —
    # so the earlier pointer has no downstream content effect.
    assert get_approved_artifact(novel_id, "review") == "structural findings"
