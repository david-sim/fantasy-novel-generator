"""Accept→persist→retrieve tests (ADR-012, docs/ARCHITECTURE.md §4.5).

Covers:
- ``ARTIFACT_KINDS`` carries the new ``canon``/``plan``/``final_review`` kinds;
- ``GET /api/artifacts/{id}/versions`` returns ``content`` (+ ``source_context``)
  alongside the existing metadata;
- ``get_approved_artifact`` resolution order (approved stage version →
  explicitly approved version → current version → None), novel-scoped;
- ``tasks.py`` populating the compact context (§4.8.2): ``context_digest`` +
  ``retrieved_canon`` + ``context_contract`` from the persisted artifacts.
"""

import inspect
import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, select  # noqa: E402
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
from app.services import context  # noqa: E402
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
    # ``app.services.context`` opens its own session through the models engine,
    # so the compact-context assembler has to read the same schema.
    monkeypatch.setattr("app.db.models.engine", engine)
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
    entry = response.json()[0]
    assert entry["version_number"] == 1
    assert entry["origin"] == "agent"
    assert entry["approval_status"] == "provisional"
    assert entry["content"] == "The canon document"
    assert entry["source_context"] == {"run_id": "run-42"}
    # ADR-021: the history rows also carry the change note + timestamp.
    assert entry["change_summary"] is None
    assert entry["created_at"]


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
    """Accept brief/canon/plan + approve the owning stages; no vector retrieval.

    The canon Accept also materializes typed rows (§4.7.5) so the digest carries
    a real name/type/status index.
    """
    monkeypatch.setattr("app.services.context.retrieve", lambda *args, **kwargs: [])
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
        session.add(Character(novel_id=novel_id, name="Kael", role="protagonist"))
        session.add(Creature(novel_id=novel_id, name="Vorath"))
        session.add(CanonRecord(novel_id=novel_id, owner_id=OWNER, record_type="place", name="Ash Court", content="A drowned palace.", status="approved"))
        session.add(Chapter(novel_id=novel_id, chapter_number=1, title="The Crossing", pov="third_limited", tense="past", word_count_target=3000))
        session.commit()
    return novel_id


def test_world_and_cast_builder_gets_the_digest_not_the_brief_body(approved_db):
    """§4.8.2: the approved brief arrives folded into the digest, never inlined."""
    invoke, captured = _capture_invoke()
    tasks.world_and_cast_builder("propose the world", novel_id=approved_db, invoke=invoke)
    inputs = captured["inputs"]
    assert "APPROVED-BRIEF" in inputs["context_digest"]
    # The full-body inputs the old wiring passed are gone.
    assert "approved_brief" not in inputs
    assert "approved_canon" not in inputs
    assert "approved_plan" not in inputs
    # Canon bodies are not inlined either: only the name | type | status index.
    assert "Kael | character | approved" in inputs["context_digest"]
    assert "Ash Court | place | approved" in inputs["context_digest"]
    assert "A drowned palace." not in inputs["context_digest"]
    assert inputs["context_contract"]


def test_story_architect_digest_carries_the_plan_slots(approved_db):
    invoke, captured = _capture_invoke()
    tasks.story_architect("design the story", novel_id=approved_db, invoke=invoke)
    digest = captured["inputs"]["context_digest"]
    assert "APPROVED-BRIEF" in digest
    assert "1 | The Crossing | third_limited | past | 3000" in digest
    assert "APPROVED-CANON" not in digest  # the canon document body never inlines
    assert "APPROVED-PLAN" not in digest  # nor the plan document body


def test_drafting_partner_gets_digest_retrieved_and_contract(approved_db, monkeypatch):
    monkeypatch.setattr(
        "app.services.context.retrieve",
        lambda kind, query, novel_id, k=8, max_chars=1200: []
        if kind != "magic"
        else [
            {
                "id": "vec-1",
                "text": "Ice magic costs a memory.",
                "metadata": {"name": "Winter Rule", "type": "magic_rule", "status": "approved"},
                "distance": 0.2,
            }
        ],
    )
    invoke, captured = _capture_invoke()
    tasks.drafting_partner("write chapter one", novel_id=approved_db, mode="draft", invoke=invoke)
    inputs = captured["inputs"]
    assert "APPROVED-BRIEF" in inputs["context_digest"]
    # Typed bodies arrive as clean records — no internal accounting keys.
    assert inputs["retrieved_canon"] == [
        {"name": "Winter Rule", "type": "magic_rule", "status": "approved", "text": "Ice magic costs a memory."}
    ]
    assert "do not re-ask" in inputs["context_contract"].lower()
    assert "flag the conflict" in inputs["context_contract"].lower()


def test_story_editor_gets_digest_and_contract(approved_db):
    invoke, captured = _capture_invoke()
    tasks.story_editor("continuity pass", novel_id=approved_db, mode="continuity", invoke=invoke)
    inputs = captured["inputs"]
    assert "APPROVED-BRIEF" in inputs["context_digest"]
    assert "Vorath | creature | approved" in inputs["context_digest"]
    assert inputs["context_contract"]


def test_publication_readiness_advisor_gets_the_compact_context(approved_db):
    """D-T066-3 (REQ-045): stage 7 is downstream too — digest + contract, not a bare instruction.

    Before the fix the advisor called ``run_agent`` directly with
    ``{"instruction": ...}``, so it checked a publication package it could not see
    and the run recorded a NULL ``input_manifest``.
    """
    assert "novel_id" in inspect.signature(tasks.publication_readiness_advisor).parameters

    invoke, captured = _capture_invoke()
    result = tasks.publication_readiness_advisor("what is missing before I query agents?", novel_id=approved_db, invoke=invoke)

    inputs = captured["inputs"]
    assert inputs["instruction"] == "what is missing before I query agents?"
    # The established facts the checklist has to account for.
    assert "APPROVED-BRIEF" in inputs["context_digest"]
    assert "Kael | character | approved" in inputs["context_digest"]
    assert "1 | The Crossing | third_limited | past | 3000" in inputs["context_digest"]
    # The do-not-re-ask / flag-conflict contract is injected like every other run.
    assert "do not re-ask" in inputs["context_contract"].lower()
    assert "flag the conflict" in inputs["context_contract"].lower()
    # Bodies are still never inlined, and no chapter was scoped to this run.
    assert "A drowned palace." not in inputs["context_digest"]
    assert "APPROVED-CANON" not in inputs["context_digest"]
    assert "manuscript_context" not in inputs
    # ``publication_preparation`` has no typed retrieval scope in
    # ``context._RETRIEVAL_QUERIES``, so the empty block is omitted rather than sent.
    assert "retrieved_canon" not in inputs
    # The runner received the agent it claims to be running.
    assert captured["manifest"]["agent_id"] == "publication_readiness_advisor"
    assert captured["manifest"]["instruction"] == "what is missing before I query agents?"

    # …and the assembled manifest travels back to the worker (§4.8.2).
    manifest = result[tasks.INPUT_MANIFEST_KEY]
    assert manifest["agent_id"] == "publication_readiness_advisor"
    assert manifest["novel_id"] == approved_db
    assert manifest["mode"] is None
    assert manifest["chapter_id"] is None
    assert {"brief", "canon", "plan"} <= {entry["kind"] for entry in manifest["artifacts"]}
    assert manifest["tokens"]["digest"] == context.estimate_tokens(inputs["context_digest"])
    assert manifest["total_tokens"] <= context.TOTAL_CAP_TOKENS
    assert manifest["raw_qa_tokens"] == 0
    assert context.manifest_is_json_safe(manifest)


def test_publication_readiness_advisor_without_a_novel_sends_only_the_contract(monkeypatch):
    """A novel-less advisor run degrades exactly like the other tasks (no ghost context)."""
    monkeypatch.setattr("app.services.context.retrieve", lambda *args, **kwargs: [])
    invoke, captured = _capture_invoke()
    result = tasks.publication_readiness_advisor("generic route checklist", invoke=invoke)

    inputs = captured["inputs"]
    assert "context_digest" not in inputs
    assert "retrieved_canon" not in inputs
    assert "manuscript_context" not in inputs
    assert inputs["context_contract"]
    manifest = result[tasks.INPUT_MANIFEST_KEY]
    assert manifest["novel_id"] is None
    assert "only the instruction and the context contract" in manifest["exclusion_note"]


def test_full_approved_bodies_are_never_inlined(approved_db, studio_engine):
    """ADR-020: a huge approved canon/plan/brief cannot blow the assembled budget."""
    with Session(studio_engine) as session:
        canon = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "canon"))
        snapshot(session, canon.id, "canon body " * 20000, origin="agent")
        plan = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "plan"))
        snapshot(session, plan.id, "plan body " * 20000, origin="agent")
        brief = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "brief"))
        snapshot(session, brief.id, "brief body " * 20000, origin="agent")

    invoke, captured = _capture_invoke()
    tasks.story_editor("continuity pass", novel_id=approved_db, mode="continuity", invoke=invoke)
    inputs = captured["inputs"]
    assert "approved_brief" not in inputs
    assert "approved_canon" not in inputs
    assert "approved_plan" not in inputs
    digest = inputs["context_digest"]
    assert "canon body" not in digest
    assert "plan body" not in digest
    assert context.estimate_tokens(digest) <= context.DIGEST_CAP_TOKENS
    manifest = context.build_context_manifest(approved_db, "story_editor", "continuity")["manifest"]
    assert manifest["total_tokens"] <= context.TOTAL_CAP_TOKENS


def test_full_approved_bodies_are_never_inlined(approved_db, studio_engine):
    """ADR-020: a huge approved canon/plan/brief cannot blow the assembled budget."""
    with Session(studio_engine) as session:
        canon = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "canon"))
        snapshot(session, canon.id, "canon body " * 20000, origin="agent")
        plan = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "plan"))
        snapshot(session, plan.id, "plan body " * 20000, origin="agent")
        brief = session.scalar(select(Artifact).where(Artifact.novel_id == approved_db, Artifact.kind == "brief"))
        snapshot(session, brief.id, "brief body " * 20000, origin="agent")

    invoke, captured = _capture_invoke()
    tasks.story_editor("continuity pass", novel_id=approved_db, mode="continuity", invoke=invoke)
    inputs = captured["inputs"]
    assert "approved_brief" not in inputs
    assert "approved_canon" not in inputs
    assert "approved_plan" not in inputs
    digest = inputs["context_digest"]
    assert "canon body" not in digest
    assert "plan body" not in digest
    # §4.5 rule 1 still decides *which* version feeds forward: the stage-pinned
    # approved version, not the newer (unapproved) 120k-character snapshot.
    assert "APPROVED-BRIEF" in digest
    assert "brief body" not in digest
    assert context.estimate_tokens(digest) <= context.DIGEST_CAP_TOKENS
    manifest = context.build_context_manifest(approved_db, "story_editor", "continuity")["manifest"]
    assert manifest["tokens"]["digest"] <= context.DIGEST_CAP_TOKENS
    assert manifest["total_tokens"] <= context.TOTAL_CAP_TOKENS


def test_run_records_the_assembled_manifest(approved_db):
    """§4.8.2 item 6: the manifest travels back to the worker for AgentRun."""
    invoke, captured = _capture_invoke()
    result = tasks.story_architect("design the story", novel_id=approved_db, invoke=invoke)
    manifest = result[tasks.INPUT_MANIFEST_KEY]
    assert manifest["agent_id"] == "story_architect"
    assert manifest["novel_id"] == approved_db
    kinds = {entry["kind"] for entry in manifest["artifacts"]}
    assert {"brief", "canon", "plan"} <= kinds
    assert manifest["tokens"]["digest"] <= context.DIGEST_CAP_TOKENS
    assert manifest["total_tokens"] <= context.TOTAL_CAP_TOKENS
    assert manifest["raw_qa_tokens"] == 0
    # The task's structured result is untouched by the manifest key.
    assert captured["inputs"]["instruction"] == "design the story"


def test_approved_inputs_omitted_without_novel_or_content(studio_engine, novel_id, monkeypatch):
    """novel_id=None sends no context; an un-populated novel sends almost none."""
    monkeypatch.setattr("app.services.context.retrieve", lambda *args, **kwargs: [])
    invoke, captured = _capture_invoke()
    tasks.story_architect("plan", invoke=invoke)  # no novel_id
    inputs = captured["inputs"]
    assert "context_digest" not in inputs
    assert "retrieved_canon" not in inputs
    assert inputs["context_contract"]  # the no-re-ask contract is always injected

    invoke, captured = _capture_invoke()
    tasks.story_architect("plan", novel_id=novel_id, invoke=invoke)  # nothing accepted yet
    inputs = captured["inputs"]
    # No accepted artifacts and no retrieval hits: only the novel's own title is
    # an established fact, and the empty blocks are omitted rather than sent as "".
    assert "retrieved_canon" not in inputs
    assert "manuscript_context" not in inputs
    assert inputs["context_digest"] == "# Established brief\ntitle: Test Novel"

    invoke, captured = _capture_invoke()
    tasks.story_architect("plan", novel_id=9999, invoke=invoke)  # unknown/foreign novel
    assert "context_digest" not in captured["inputs"]


def test_accept_through_api_then_feeds_forward(approved_db, novel_id, studio_engine, monkeypatch):
    """Full accept→persist→approve→compact-context loop through the real endpoints."""
    monkeypatch.setattr("app.services.context.retrieve", lambda *args, **kwargs: [])
    created = client.post(f"/api/novels/{novel_id}/artifacts", json={"kind": "review"})
    assert created.status_code == 201
    artifact_id = created.json()["id"]
    accepted = client.post(
        f"/api/artifacts/{artifact_id}/versions",
        json={"content": "Accepted review text", "origin": "agent", "approval_status": "provisional", "source_context": {"run_id": "r-1"}},
    )
    assert accepted.status_code == 201
    assert accepted.json()["version_number"] == 1

    invoke, captured = _capture_invoke()
    tasks.drafting_partner("continue", novel_id=approved_db, invoke=invoke)
    inputs = captured["inputs"]
    # Approved upstream facts are still there (brief in the digest), and the
    # accepted review document is *not* a downstream feed (§4.5 table).
    assert "APPROVED-BRIEF" in inputs["context_digest"]
    assert "Accepted review text" not in inputs["context_digest"]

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
