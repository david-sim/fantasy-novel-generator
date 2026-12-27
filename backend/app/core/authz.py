from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy.orm import Session


def require_owned(session: Session, model, resource_id, owner_id: str):
    """Fetch a resource and enforce that it is owned by ``owner_id``.

    Raises 404 when the resource does not exist and 403 when it belongs to
    another owner. Returns the row otherwise.
    """
    row = session.get(model, resource_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found.")
    if getattr(row, "owner_id", None) != owner_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not yours.")
    return row
