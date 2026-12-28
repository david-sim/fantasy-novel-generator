"""Auth-gate tests for the workflow endpoints (novels/stages/artifacts).

Behavioural tests for the stage state machine and the ADR-010 agent binding
(GET /stages fields, 409 approve guards) live in tests/test_stages_api.py.
"""

import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)


def test_list_stages_requires_auth():
    assert client.get("/api/novels/1/stages").status_code == 401


def test_approve_stage_requires_auth():
    assert client.post("/api/novels/1/stages/creative_brief/approve").status_code == 401


def test_approve_unknown_stage_still_requires_auth():
    # Auth is enforced before stage-type validation / the 409 guard.
    assert client.post("/api/novels/1/stages/not_a_stage/approve").status_code == 401


def test_create_artifact_requires_auth():
    assert client.post("/api/novels/1/artifacts", json={"kind": "brief"}).status_code == 401


def test_list_artifacts_requires_auth():
    assert client.get("/api/novels/1/artifacts").status_code == 401


def test_create_version_requires_auth():
    assert client.post("/api/artifacts/1/versions", json={"content": "x"}).status_code == 401


def test_get_versions_requires_auth():
    assert client.get("/api/artifacts/1/versions").status_code == 401


def test_restore_requires_auth():
    assert client.post("/api/artifacts/1/versions/1/restore").status_code == 401
