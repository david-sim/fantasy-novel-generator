from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import UsageLedgerEntry


def record_usage(session: Session, *, owner_id: str, provider: str, model: str, novel_id: int | None = None, run_id: str | None = None, input_tokens: int = 0, output_tokens: int = 0, cached_tokens: int = 0, cost=None, credits: int = 0, status: str = "settled") -> UsageLedgerEntry:
    entry = UsageLedgerEntry(owner_id=owner_id, novel_id=novel_id, run_id=run_id, provider=provider, model=model, input_tokens=input_tokens, output_tokens=output_tokens, cached_tokens=cached_tokens, cost=cost, credits=credits, status=status)
    session.add(entry)
    session.commit()
    session.refresh(entry)
    return entry


def credits_for_tokens(input_tokens: int, output_tokens: int) -> int:
    """Credit cost of a call: one credit per 1k tokens, always at least one."""
    return max(1, (int(input_tokens) + int(output_tokens)) // 1000)


def credits_used(session: Session, owner_id: str) -> int:
    total = session.scalar(select(func.coalesce(func.sum(UsageLedgerEntry.credits), 0)).where(UsageLedgerEntry.owner_id == owner_id)) or 0
    return int(total)


def tokens_used(session: Session, owner_id: str) -> dict:
    in_tok = session.scalar(select(func.coalesce(func.sum(UsageLedgerEntry.input_tokens), 0)).where(UsageLedgerEntry.owner_id == owner_id)) or 0
    out_tok = session.scalar(select(func.coalesce(func.sum(UsageLedgerEntry.output_tokens), 0)).where(UsageLedgerEntry.owner_id == owner_id)) or 0
    cached_tok = session.scalar(select(func.coalesce(func.sum(UsageLedgerEntry.cached_tokens), 0)).where(UsageLedgerEntry.owner_id == owner_id)) or 0
    return {"input_tokens": int(in_tok), "output_tokens": int(out_tok), "cached_tokens": int(cached_tok)}


def usage_summary(session: Session, owner_id: str) -> dict:
    summary = {"credits_used": credits_used(session, owner_id)}
    summary.update(tokens_used(session, owner_id))
    return summary


def can_spend(session: Session, owner_id: str, allowance_credits: int, requested_credits: int) -> bool:
    return credits_used(session, owner_id) + requested_credits <= allowance_credits
