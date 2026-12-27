"""
Schema smoke tests for the WS-A data-model foundation (T-007): series,
artifacts with versions, workflow stages, approval events and the usage ledger.

These assert against SQLAlchemy metadata only — ``app.db.models`` builds its
engine lazily and never opens a connection at import time, so no live
Postgres instance is required.
"""

from sqlalchemy import UniqueConstraint

from app.db.models import (
    AgentRun,
    ApprovalEvent,
    Artifact,
    ArtifactVersion,
    Base,
    Novel,
    Series,
    UsageLedgerEntry,
    WorkflowStage,
)


def test_ws_a_tables_registered_in_metadata():
    tables = Base.metadata.tables
    for name in (
        "series",
        "artifact",
        "artifact_version",
        "workflow_stage",
        "approval_event",
        "usage_ledger_entry",
    ):
        assert name in tables, f"expected table missing from Base.metadata: {name}"


def test_novel_has_series_id():
    columns = {col.name for col in Novel.__table__.columns}
    assert "series_id" in columns


def test_owner_scoped_tables_carry_owner_id():
    # WS-A convention: every user-owned table is scoped by owner_id.
    for model in (Series, Artifact, ApprovalEvent, UsageLedgerEntry):
        columns = {col.name for col in model.__table__.columns}
        assert "owner_id" in columns, f"{model.__name__} is missing 'owner_id'"


def test_artifact_version_columns():
    columns = {col.name for col in ArtifactVersion.__table__.columns}
    for name in ("version_number", "content", "origin", "approval_status"):
        assert name in columns, f"artifact_version is missing column: {name}"


def test_workflow_stage_unique_novel_stage_type():
    # One row per (novel, stage_type) — guards the WS-A stage machine.
    constraints = [
        c for c in WorkflowStage.__table__.constraints if isinstance(c, UniqueConstraint)
    ]
    assert any(
        [col.name for col in c.columns] == ["novel_id", "stage_type"] for c in constraints
    ), "workflow_stage must have UniqueConstraint(novel_id, stage_type)"


def test_artifact_version_unique_artifact_version_number():
    constraints = [
        c
        for c in ArtifactVersion.__table__.constraints
        if isinstance(c, UniqueConstraint)
    ]
    assert any(
        [col.name for col in c.columns] == ["artifact_id", "version_number"]
        for c in constraints
    ), "artifact_version must have UniqueConstraint(artifact_id, version_number)"


def test_agent_run_model_present():
    assert "agent_run" in AgentRun.metadata.tables
    assert "owner_id" in AgentRun.__table__.columns
