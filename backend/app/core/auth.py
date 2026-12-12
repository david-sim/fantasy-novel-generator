"""
Supabase Auth JWT verification.

The Next.js frontend attaches the signed-in user's Supabase session access
token as ``Authorization: Bearer <jwt>`` on every API call. We verify the
signature here and extract the ``sub`` claim (the Supabase auth user id),
which is used as ``Novel.owner_id`` to scope all data per-user.

Supabase supports two JWT signing modes, and we support both:

- **Legacy shared secret (HS256)** — older/unmigrated projects expose a
  static ``JWT Secret`` in Project Settings > API. If ``SUPABASE_JWT_SECRET``
  is set (non-empty) we verify with it directly.
- **JWT Signing Keys (asymmetric, ES256 by default; RS256 also supported)**
  — current Supabase projects no longer expose a shared secret. When
  ``SUPABASE_JWT_SECRET`` is not set, we instead verify against the
  project's public JWKS, fetched from
  ``{SUPABASE_URL}/auth/v1/.well-known/jwks.json`` and selected by the
  token's ``kid`` header. The JWKS response is cached in-memory for
  ``_JWKS_CACHE_TTL_SECONDS`` to avoid a network round-trip per request; a
  ``kid`` that isn't in the cache (e.g. after key rotation) triggers a
  single refetch before verification fails.
"""

from __future__ import annotations

import time

import httpx
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt

from app.core.config import settings

_bearer_scheme = HTTPBearer(auto_error=False)

_JWKS_CACHE_TTL_SECONDS = 10 * 60  # 10 minutes
_JWKS_SUPPORTED_ALGORITHMS = ["ES256", "RS256"]
_JWKS_FETCH_TIMEOUT_SECONDS = 10.0

# In-process JWKS cache: maps ``kid`` -> JWK dict. Module-level so it's
# shared across requests within a single server process.
_jwks_cache: dict[str, dict] = {}
_jwks_cache_fetched_at: float = 0.0


def _jwks_url() -> str:
    return f"{settings.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"


def _fetch_jwks() -> dict[str, dict]:
    """Fetch the Supabase project's JWKS and index keys by ``kid``."""
    response = httpx.get(_jwks_url(), timeout=_JWKS_FETCH_TIMEOUT_SECONDS)
    response.raise_for_status()
    keys = response.json().get("keys", [])
    return {key["kid"]: key for key in keys if "kid" in key}


def _get_jwk_for_kid(kid: str) -> dict | None:
    """
    Return the JWK matching ``kid``, refreshing the in-memory cache first if
    it is stale (TTL expired) or missing the requested key — the latter
    handles key rotation by retrying once against a fresh fetch.
    """
    global _jwks_cache, _jwks_cache_fetched_at

    cache_is_stale = (
        time.monotonic() - _jwks_cache_fetched_at
    ) > _JWKS_CACHE_TTL_SECONDS
    if cache_is_stale or kid not in _jwks_cache:
        _jwks_cache = _fetch_jwks()
        _jwks_cache_fetched_at = time.monotonic()

    return _jwks_cache.get(kid)


def _decode_with_jwks(token: str) -> dict:
    """Verify ``token`` against the Supabase project's JWKS."""
    try:
        unverified_header = jwt.get_unverified_header(token)
    except JWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token header: {exc}",
        ) from exc

    kid = unverified_header.get("kid")
    if not kid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token header is missing 'kid'.",
        )

    try:
        jwk = _get_jwk_for_kid(kid)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Could not fetch Supabase JWKS: {exc}",
        ) from exc

    if jwk is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token signing key (kid) not found in Supabase JWKS.",
        )

    try:
        return jwt.decode(
            token,
            jwk,
            algorithms=_JWKS_SUPPORTED_ALGORITHMS,
            audience="authenticated",
        )
    except JWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid or expired token: {exc}",
        ) from exc


def get_current_user_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
) -> str:
    """
    FastAPI dependency that verifies the Supabase session JWT and returns the
    authenticated user's id (the token's ``sub`` claim).

    Raises
    ------
    HTTPException
        401 if the token is missing, malformed, or fails signature/expiry
        verification.
    """
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token.",
        )

    if settings.supabase_jwt_secret:
        try:
            payload = jwt.decode(
                credentials.credentials,
                settings.supabase_jwt_secret,
                algorithms=["HS256"],
                audience="authenticated",
            )
        except JWTError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Invalid or expired token: {exc}",
            ) from exc
    else:
        if not settings.supabase_url:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=(
                    "Neither SUPABASE_JWT_SECRET nor SUPABASE_URL is "
                    "configured on the server."
                ),
            )
        payload = _decode_with_jwks(credentials.credentials)

    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token is missing the 'sub' (user id) claim.",
        )

    return str(user_id)
