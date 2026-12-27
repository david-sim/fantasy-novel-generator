import os

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)


def test_create_agent_run_requires_auth():
    assert client.post("/api/novels/1/agent-runs", json={"agent_id": "drafting_partner"}).status_code == 401


def test_get_agent_run_requires_auth():
    assert client.get("/api/agent-runs/some-run-id").status_code == 401
