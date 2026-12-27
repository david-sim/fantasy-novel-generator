import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.models import UsageLedgerEntry
from app.services.usage import can_spend, credits_for_tokens, credits_used, record_usage, usage_summary


@pytest.fixture
def session():
    engine = create_engine("sqlite://")
    UsageLedgerEntry.__table__.create(engine)
    with Session(engine) as s:
        yield s


def test_record_and_sum(session):
    record_usage(session, owner_id="u1", provider="openai", model="gpt-4o", input_tokens=100, output_tokens=50, credits=10)
    record_usage(session, owner_id="u1", provider="openai", model="gpt-4o", input_tokens=200, output_tokens=100, credits=20)
    assert credits_used(session, "u1") == 30
    s = usage_summary(session, "u1")
    assert s["credits_used"] == 30
    assert s["input_tokens"] == 300
    assert s["output_tokens"] == 150


def test_owner_isolation(session):
    record_usage(session, owner_id="u1", provider="openai", model="m", credits=10)
    record_usage(session, owner_id="u2", provider="openai", model="m", credits=99)
    assert credits_used(session, "u1") == 10
    assert credits_used(session, "u2") == 99


def test_can_spend(session):
    record_usage(session, owner_id="u1", provider="openai", model="m", credits=40)
    assert can_spend(session, "u1", allowance_credits=100, requested_credits=50) is True
    assert can_spend(session, "u1", allowance_credits=100, requested_credits=61) is False


def test_credits_for_tokens_minimum():
    assert credits_for_tokens(0, 0) == 1


def test_credits_for_tokens_scales():
    assert credits_for_tokens(3000, 1000) == 4
