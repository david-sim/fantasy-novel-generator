from fastapi import HTTPException
import pytest

from app.core.authz import require_owned


class _Row:
    def __init__(self, owner_id):
        self.owner_id = owner_id


class _FakeSession:
    def __init__(self, row=None):
        self._row = row

    def get(self, model, resource_id):
        return self._row


def test_require_owned_returns_row():
    row = _Row("user-1")
    assert require_owned(_FakeSession(row), object, 1, "user-1") is row


def test_require_owned_not_found():
    with pytest.raises(HTTPException) as exc:
        require_owned(_FakeSession(None), object, 1, "user-1")
    assert exc.value.status_code == 404


def test_require_owned_wrong_owner():
    with pytest.raises(HTTPException) as exc:
        require_owned(_FakeSession(_Row("user-2")), object, 1, "user-1")
    assert exc.value.status_code == 403
