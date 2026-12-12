"""
Smoke tests for the FastAPI app introduced in Phase 1 of the architecture
migration: route wiring and Supabase JWT auth enforcement.

These deliberately avoid touching a real database — DB-backed endpoints are
exercised against Postgres/Supabase in integration environments, not here.

Auth is tested in both of the modes ``app.core.auth`` supports: the legacy
HS256 shared-secret path (``SUPABASE_JWT_SECRET`` set) used by the module
client below, and the JWKS-based ES256 path (no secret, Supabase's modern
"JWT Signing Keys") exercised separately in ``TestJwksAuth`` with a locally
generated EC keypair and a mocked JWKS fetch — no real network call is made.
"""

import os
import time

os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "sk-test")

import httpx  # noqa: E402
import pytest  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from fastapi.security import HTTPAuthorizationCredentials  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from jose import jwk, jwt  # noqa: E402

from app.core import auth as auth_module  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def test_health_endpoint_ok():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_list_novels_requires_auth():
    response = client.get("/api/novels")
    assert response.status_code == 401


def test_get_novel_requires_auth():
    response = client.get("/api/novels/1")
    assert response.status_code == 401


def test_generate_requires_auth():
    response = client.post("/api/novels/1/generate", json={"initial_prompt": ""})
    assert response.status_code == 401


def test_invalid_bearer_token_rejected():
    response = client.get(
        "/api/novels", headers={"Authorization": "Bearer not-a-real-jwt"}
    )
    assert response.status_code == 401


def test_job_status_requires_auth():
    response = client.get("/api/novels/1/jobs/some-job-id")
    assert response.status_code == 401


class TestJwksAuth:
    """
    Verifies the JWKS-based (ES256) auth path used when
    ``SUPABASE_JWT_SECRET`` is not configured — Supabase's modern "JWT
    Signing Keys" projects.
    """

    KID = "test-kid-1"

    @pytest.fixture(autouse=True)
    def _use_jwks_mode(self, monkeypatch):
        """Force the JWKS fallback path and reset its module-level cache."""
        monkeypatch.setattr(settings, "supabase_jwt_secret", "")
        monkeypatch.setattr(settings, "supabase_url", "https://test-project.supabase.co")
        monkeypatch.setattr(auth_module, "_jwks_cache", {})
        monkeypatch.setattr(auth_module, "_jwks_cache_fetched_at", 0.0)

        private_key = ec.generate_private_key(ec.SECP256R1())
        self.private_pem = private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        ).decode()
        public_pem = private_key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode()

        jwk_dict = jwk.construct(public_pem, algorithm="ES256").to_dict()
        jwk_dict["kid"] = self.KID
        self.jwks_response = {"keys": [jwk_dict]}

        yield

    def _sign_token(self, sub: str = "user-456", kid: str | None = None) -> str:
        payload = {
            "sub": sub,
            "aud": "authenticated",
            "exp": int(time.time()) + 3600,
        }
        return jwt.encode(
            payload,
            self.private_pem,
            algorithm="ES256",
            headers={"kid": kid or self.KID},
        )

    def _mock_jwks_fetch(self, monkeypatch, call_counter: list[int] | None = None):
        def fake_get(url, timeout=None):
            if call_counter is not None:
                call_counter.append(1)
            assert url == (
                "https://test-project.supabase.co/auth/v1/.well-known/jwks.json"
            )
            return httpx.Response(200, json=self.jwks_response, request=httpx.Request("GET", url))

        monkeypatch.setattr(auth_module.httpx, "get", fake_get)

    def _credentials(self, token: str) -> HTTPAuthorizationCredentials:
        return HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)

    def test_valid_es256_token_accepted(self, monkeypatch):
        calls: list[int] = []
        self._mock_jwks_fetch(monkeypatch, calls)
        token = self._sign_token(sub="user-456")

        user_id = auth_module.get_current_user_id(self._credentials(token))

        assert user_id == "user-456"
        assert len(calls) == 1

    def test_jwks_cached_across_requests(self, monkeypatch):
        calls: list[int] = []
        self._mock_jwks_fetch(monkeypatch, calls)
        token = self._sign_token()

        auth_module.get_current_user_id(self._credentials(token))
        auth_module.get_current_user_id(self._credentials(token))

        assert len(calls) == 1

    def test_unknown_kid_triggers_single_refetch_then_fails(self, monkeypatch):
        """
        A ``kid`` that's absent from an already-fresh cache (e.g. rotated
        away) triggers exactly one refetch attempt before failing, rather
        than refetching on every request or failing without retrying.
        """
        calls: list[int] = []
        self._mock_jwks_fetch(monkeypatch, calls)

        # Prime the (now fresh, non-stale) cache with a known-good token.
        known_token = self._sign_token()
        auth_module.get_current_user_id(self._credentials(known_token))
        assert len(calls) == 1

        # A different kid that was never in the JWKS response still triggers
        # exactly one more fetch attempt (the rotation-handling refetch).
        unknown_kid_token = self._sign_token(kid="some-other-kid")
        with pytest.raises(HTTPException) as exc_info:
            auth_module.get_current_user_id(self._credentials(unknown_kid_token))

        assert exc_info.value.status_code == 401
        assert len(calls) == 2

    def test_invalid_token_rejected_in_jwks_mode(self, monkeypatch):
        self._mock_jwks_fetch(monkeypatch)

        with pytest.raises(HTTPException) as exc_info:
            auth_module.get_current_user_id(self._credentials("not-a-real-jwt"))

        assert exc_info.value.status_code == 401

    def test_missing_both_secret_and_url_returns_500(self, monkeypatch):
        monkeypatch.setattr(settings, "supabase_url", "")
        token = self._sign_token()

        with pytest.raises(HTTPException) as exc_info:
            auth_module.get_current_user_id(self._credentials(token))

        assert exc_info.value.status_code == 500
