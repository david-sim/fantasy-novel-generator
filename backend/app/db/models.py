"""
SQLAlchemy 2.0 ORM models for NovelEngine.

Database URL is read from the DATABASE_URL environment variable. The
production target is a Supabase-managed Postgres instance; a local Postgres
DSN is used as the fallback default for local development
(``postgresql+psycopg://postgres:postgres@localhost:5432/novelengine``).
SQLite is no longer supported — ``LoreEmbedding`` (see below) requires the
``pgvector`` Postgres extension.
"""

import os
from datetime import datetime
from typing import List, Optional

from sqlalchemy import (
    JSON,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    create_engine,
    func,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    MappedColumn,
    mapped_column,
    relationship,
)
from pgvector.sqlalchemy import Vector

# Dimensionality of OpenAI's text-embedding-3-small model, used by
# app.db.vector_store. Keep in sync if the embedding model changes.
EMBEDDING_DIMENSIONS = 1536

DATABASE_URL: str = os.getenv(
    "DATABASE_URL",
    "postgresql+psycopg://postgres:postgres@localhost:5432/novelengine",
)

engine = create_engine(DATABASE_URL, echo=False)


class Base(DeclarativeBase):
    """Shared declarative base for all models."""
    pass


# ---------------------------------------------------------------------------
# Novel
# ---------------------------------------------------------------------------

class Novel(Base):
    __tablename__ = "novel"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )  # Supabase auth user id (JWT 'sub' claim) — scopes novels per-user
    series_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("series.id", ondelete="SET NULL"), index=True
    )  # Optional grouping (WS-A); novels survive series deletion via SET NULL
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    genre: Mapped[Optional[str]] = mapped_column(String(100))
    tone: Mapped[Optional[str]] = mapped_column(Text)
    themes: Mapped[Optional[str]] = mapped_column(Text)          # comma-separated or JSON string
    synopsis: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relationships
    chapters: Mapped[List["Chapter"]] = relationship(
        "Chapter", back_populates="novel", cascade="all, delete-orphan"
    )
    characters: Mapped[List["Character"]] = relationship(
        "Character", back_populates="novel", cascade="all, delete-orphan"
    )
    creatures: Mapped[List["Creature"]] = relationship(
        "Creature", back_populates="novel", cascade="all, delete-orphan"
    )
    canon_records: Mapped[List["CanonRecord"]] = relationship(
        "CanonRecord", back_populates="novel", cascade="all, delete-orphan"
    )
    agent_runs: Mapped[List["AgentRun"]] = relationship(
        "AgentRun", back_populates="novel", cascade="all, delete-orphan"
    )
    # series_id is nulled by the FK on series deletion; no delete-orphan here
    # on purpose so removing a Series never destroys its novels.
    series: Mapped[Optional["Series"]] = relationship(
        "Series", back_populates="novels"
    )
    artifacts: Mapped[List["Artifact"]] = relationship(
        "Artifact", back_populates="novel", cascade="all, delete-orphan"
    )
    stages: Mapped[List["WorkflowStage"]] = relationship(
        "WorkflowStage", back_populates="novel", cascade="all, delete-orphan"
    )
    approvals: Mapped[List["ApprovalEvent"]] = relationship(
        "ApprovalEvent", back_populates="novel", cascade="all, delete-orphan"
    )
    usage_entries: Mapped[List["UsageLedgerEntry"]] = relationship(
        "UsageLedgerEntry", back_populates="novel", cascade="all, delete-orphan"
    )

    def __repr__(self) -> str:
        return f"<Novel id={self.id!r} title={self.title!r}>"


# ---------------------------------------------------------------------------
# Chapter
# ---------------------------------------------------------------------------

class Chapter(Base):
    __tablename__ = "chapter"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False
    )
    chapter_number: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[Optional[str]] = mapped_column(String(255))
    beat_outline: Mapped[Optional[str]] = mapped_column(Text)    # plot beat notes
    content: Mapped[Optional[str]] = mapped_column(Text)         # generated markdown prose
    summary: Mapped[Optional[str]] = mapped_column(Text)         # short recap for continuity
    # Chapter slot columns (v0.4 / ADR-014, docs/ARCHITECTURE.md §4.7.4):
    # materialized from the accepted story_design plan grid by
    # ``app.services.materialize.materialize_plan_slots`` and editable per
    # chapter via PATCH /api/novels/{id}/chapters/{chapter_id}. All nullable:
    # pre-existing or manually created rows may carry none of them, and
    # ``chapter_number`` is the ordered slot index.
    pov: Mapped[Optional[str]] = mapped_column(String(100))
    tense: Mapped[Optional[str]] = mapped_column(String(100))
    word_count_target: Mapped[Optional[int]] = mapped_column(Integer)
    goal: Mapped[Optional[str]] = mapped_column(Text)
    obstacle: Mapped[Optional[str]] = mapped_column(Text)
    outcome: Mapped[Optional[str]] = mapped_column(Text)
    red_team_score: Mapped[Optional[int]] = mapped_column(Integer)  # 1-10 critique score
    red_team_notes: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="chapters")

    def __repr__(self) -> str:
        return f"<Chapter id={self.id!r} number={self.chapter_number!r} novel_id={self.novel_id!r}>"


# ---------------------------------------------------------------------------
# Character
# ---------------------------------------------------------------------------

class Character(Base):
    __tablename__ = "character"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[Optional[str]] = mapped_column(String(100))     # protagonist, antagonist, etc.
    backstory: Mapped[Optional[str]] = mapped_column(Text)
    personality: Mapped[Optional[str]] = mapped_column(Text)
    abilities: Mapped[Optional[str]] = mapped_column(Text)
    arc_summary: Mapped[Optional[str]] = mapped_column(Text)
    chroma_doc_id: Mapped[Optional[str]] = mapped_column(String(255))  # reference to ChromaDB doc
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="characters")

    def __repr__(self) -> str:
        return f"<Character id={self.id!r} name={self.name!r}>"


# ---------------------------------------------------------------------------
# Creature
# ---------------------------------------------------------------------------

class Creature(Base):
    __tablename__ = "creature"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    species_type: Mapped[Optional[str]] = mapped_column(String(100))
    ecology: Mapped[Optional[str]] = mapped_column(Text)
    magical_traits: Mapped[Optional[str]] = mapped_column(Text)
    lore_description: Mapped[Optional[str]] = mapped_column(Text)
    chroma_doc_id: Mapped[Optional[str]] = mapped_column(String(255))  # reference to ChromaDB doc
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="creatures")

    def __repr__(self) -> str:
        return f"<Creature id={self.id!r} name={self.name!r}>"


# ---------------------------------------------------------------------------
# AgentRun — WS-C3c single-agent run tracking (Redis + RQ)
# ---------------------------------------------------------------------------

class AgentRun(Base):
    __tablename__ = "agent_run"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    novel_id: Mapped[int] = mapped_column(Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id: Mapped[str] = mapped_column(String(100), nullable=False)
    mode: Mapped[Optional[str]] = mapped_column(String(100))
    status: Mapped[str] = mapped_column(String(50), nullable=False, default="queued")
    result: Mapped[Optional[dict]] = mapped_column(JSON)
    # ADR-020 (docs/ARCHITECTURE.md §4.8.2): the context manifest the worker
    # assembled for this run (artifact versions used, included/truncated/
    # excluded records, token counts vs caps, degraded flag and the
    # author-visible exclusion note). Additive + nullable; surfaced through
    # GET /api/agent-runs/{id} so the panel can show what the agent saw.
    input_manifest: Mapped[Optional[dict]] = mapped_column(JSON)
    error_message: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    novel: Mapped["Novel"] = relationship("Novel", back_populates="agent_runs")

    def __repr__(self) -> str:
        return f"<AgentRun id={self.id!r} agent={self.agent_id!r} status={self.status!r}>"


# ---------------------------------------------------------------------------
# LoreEmbedding — pgvector-backed replacement for the ChromaDB vector store
# ---------------------------------------------------------------------------

class LoreEmbedding(Base):
    """
    A single embedded lore document, replacing the old ChromaDB collections.

    ``collection_name`` mirrors the old Chroma "collection" concept (e.g.
    ``world_lore``, ``creatures``) so ``app.db.vector_store`` can keep the
    same read/write API agent nodes already use. Similarity search uses the
    pgvector ``<=>`` cosine-distance operator via ``embedding.cosine_distance``.
    """

    __tablename__ = "lore_embedding"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)  # UUID string
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False
    )
    collection_name: Mapped[str] = mapped_column(String(100), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    doc_metadata: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    embedding: Mapped[list] = mapped_column(Vector(EMBEDDING_DIMENSIONS), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index("ix_lore_embedding_novel_collection", "novel_id", "collection_name"),
    )

    def __repr__(self) -> str:
        return (
            f"<LoreEmbedding id={self.id!r} collection={self.collection_name!r} "
            f"novel_id={self.novel_id!r}>"
        )


# ---------------------------------------------------------------------------
# WS-A data-model foundation: series, artifacts (+ versions), workflow
# stages, approvals and the usage ledger.
# ---------------------------------------------------------------------------

# Accept→persist artifact kinds. ADR-019 (docs/ARCHITECTURE.md §4.8.1): there is
# deliberately **no** ``qa``/``qa_history`` kind — clarification answers are
# folded into the accepted brief/canon/plan content, and the raw transcript
# stays in run history, never a downstream retrieval source.
ARTIFACT_KINDS = (
    "brief",
    "world",
    "character",
    "outline",
    "chapter",
    "scene",
    "review",
    "style_sheet",
    "checklist",
    "manuscript",
    # ADR-012 (docs/ARCHITECTURE.md §4.5): accept→persist containers for the
    # connected Story Studio flow. `canon` holds the accepted world/cast
    # document, `plan` the accepted story-design plan, and `final_review` the
    # author's final-checks record.
    "canon",
    "plan",
    "final_review",
)

ARTIFACT_VERSION_ORIGINS = ("writer", "agent")

ARTIFACT_VERSION_STATUSES = ("provisional", "approved", "discarded", "superseded")

WORKFLOW_STAGE_TYPES = (
    "creative_brief",
    "world_and_cast",
    "story_design",
    "draft",
    "structural_review",
    "editorial_passes",
    "publication_preparation",
    "final_checks",
)

WORKFLOW_STAGE_STATUSES = ("locked", "in_progress", "needs_review", "approved")

APPROVAL_DECISIONS = ("approved", "rejected")

USAGE_LEDGER_STATUSES = ("reserved", "settled", "adjusted", "refunded")

# Typed canon record categories for the non-character/creature world/cast
# records materialized on canon acceptance (v0.4 / ADR-015,
# docs/ARCHITECTURE.md §4.7.5). The list is advisory for validation/UI hints;
# the column stays a free-form String so agents can propose new kinds without
# a schema change. ``character``/``creature`` materialize into their own
# tables and never appear as CanonRecord rows.
CANON_RECORD_TYPES = (
    "place",
    "faction",
    "magic_rule",
    "timeline_event",
    "terminology",
    "relationship",
    "knowledge",
    "other",
)

CANON_RECORD_PROVENANCES = ("writer", "agent")


class Series(Base):
    """
    Owner-scoped grouping of novels that share a world, cast or brand.

    Deletion never cascades to novels: ``Novel.series_id`` carries
    ``ondelete="SET NULL"``, so the novels survive and simply become
    ungrouped.
    """

    __tablename__ = "series"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )  # Supabase auth user id (JWT 'sub' claim) — scopes series per-user
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relationships
    novels: Mapped[List["Novel"]] = relationship("Novel", back_populates="series")

    def __repr__(self) -> str:
        return f"<Series id={self.id!r} title={self.title!r}>"


class Artifact(Base):
    """
    A named piece of authored output for a novel (brief, world doc, chapter,
    review, ...). The row itself is a stable handle; every editable snapshot
    lives in ``ArtifactVersion``.
    """

    __tablename__ = "artifact"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )  # Supabase auth user id (JWT 'sub' claim) — scopes artifacts per-user
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(100), nullable=False)  # see ARTIFACT_KINDS
    current_version_number: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="artifacts")
    versions: Mapped[List["ArtifactVersion"]] = relationship(
        "ArtifactVersion",
        back_populates="artifact",
        cascade="all, delete-orphan",
        order_by="ArtifactVersion.version_number",
    )

    def __repr__(self) -> str:
        return (
            f"<Artifact id={self.id!r} kind={self.kind!r} novel_id={self.novel_id!r} "
            f"current_version_number={self.current_version_number!r}>"
        )


class ArtifactVersion(Base):
    """
    Immutable snapshot of an artifact's content. New content is always a new
    version row (unique per ``artifact_id`` + ``version_number``); existing
    rows are only ever mutated through ``approval_status`` transitions.

    Provenance lives in ``source_context`` (ADR-019/ADR-021): Accept writes
    ``{run_id, stage_type}``, a pencil edit writes ``{edited_from,
    stage_type}`` and a restore writes ``{restored_from}``. ``change_summary``
    carries the author's own note about what changed.
    """

    __tablename__ = "artifact_version"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    artifact_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("artifact.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    origin: Mapped[str] = mapped_column(
        String(50), nullable=False
    )  # writer | agent — see ARTIFACT_VERSION_ORIGINS
    approval_status: Mapped[str] = mapped_column(
        String(50), nullable=False, default="provisional"
    )  # provisional | approved | discarded | superseded
    source_context: Mapped[Optional[dict]] = mapped_column(
        JSON
    )  # metadata about the run/inputs that produced this version
    # ADR-021 (docs/ARCHITECTURE.md §4.8.3): human change note for an edit
    # ("Expanded tone and viewpoint; tightened theme."). Additive + nullable:
    # every pre-existing version row keeps NULL and stays byte-identical.
    change_summary: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        UniqueConstraint("artifact_id", "version_number"),
    )

    # Relationships
    artifact: Mapped["Artifact"] = relationship(
        "Artifact", back_populates="versions"
    )

    def __repr__(self) -> str:
        return (
            f"<ArtifactVersion id={self.id!r} artifact_id={self.artifact_id!r} "
            f"version_number={self.version_number!r} "
            f"approval_status={self.approval_status!r}>"
        )


class WorkflowStage(Base):
    """
    One stage of the eight-step novel-creation workflow for a given novel.
    Exactly one row per (novel, stage_type); ``position`` fixes the ordering.
    """

    __tablename__ = "workflow_stage"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage_type: Mapped[str] = mapped_column(
        String(100), nullable=False
    )  # see WORKFLOW_STAGE_TYPES
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(50), nullable=False, default="locked"
    )  # locked | in_progress | needs_review | approved
    approved_version_id: Mapped[Optional[int]] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint("novel_id", "stage_type"),
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="stages")

    def __repr__(self) -> str:
        return (
            f"<WorkflowStage id={self.id!r} novel_id={self.novel_id!r} "
            f"stage_type={self.stage_type!r} status={self.status!r}>"
        )


class ApprovalEvent(Base):
    """
    Audit record of a writer approve/reject decision on a stage and/or a
    specific artifact version. Append-only.
    """

    __tablename__ = "approval_event"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )  # Supabase auth user id (JWT 'sub' claim) — scopes approvals per-user
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage_type: Mapped[Optional[str]] = mapped_column(String(100))
    artifact_version_id: Mapped[Optional[int]] = mapped_column(Integer)
    decision: Mapped[str] = mapped_column(
        String(50), nullable=False
    )  # approved | rejected — see APPROVAL_DECISIONS
    note: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="approvals")

    def __repr__(self) -> str:
        return (
            f"<ApprovalEvent id={self.id!r} novel_id={self.novel_id!r} "
            f"decision={self.decision!r}>"
        )


class UsageLedgerEntry(Base):
    """
    One metered provider call for billing/quotas. Entries may exist before a
    run is tied to a novel (``novel_id`` nullable, e.g. agent exploration),
    and move through reserve/settle/adjust/refund states.
    """

    __tablename__ = "usage_ledger_entry"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )  # Supabase auth user id (JWT 'sub' claim) — scopes usage per-user
    novel_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=True, index=True
    )
    run_id: Mapped[Optional[str]] = mapped_column(
        String(36), index=True
    )  # groups entries produced by one logical generation run
    provider: Mapped[str] = mapped_column(String(100), nullable=False)
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cached_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost: Mapped[Optional[float]] = mapped_column(Numeric(12, 6))
    credits: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(
        String(50), nullable=False, default="settled"
    )  # reserved | settled | adjusted | refunded
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="usage_entries")

    def __repr__(self) -> str:
        return (
            f"<UsageLedgerEntry id={self.id!r} provider={self.provider!r} "
            f"model={self.model!r} status={self.status!r}>"
        )


# ---------------------------------------------------------------------------
# CanonRecord — v0.4 (ADR-015, docs/ARCHITECTURE.md §4.7.5) typed,
# owner-scoped world/cast record for the non-character/creature categories.
# ``character``/``creature`` proposals materialize into their own tables; every
# other canon record (place/faction/magic_rule/...) lands here so it is
# addressable, navigable and editable in the World & Cast left-nav section.
# The single ``canon`` artifact remains the downstream-feed container.
# ---------------------------------------------------------------------------

class CanonRecord(Base):
    __tablename__ = "canon_record"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("novel.id", ondelete="CASCADE"), nullable=False, index=True
    )
    owner_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    record_type: Mapped[str] = mapped_column(String(100), nullable=False, default="other")
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    content: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(50), nullable=False, default="provisional")
    provenance: Mapped[str] = mapped_column(String(50), nullable=False, default="writer")
    # Version link back to the canon ArtifactVersion that materialized this
    # record (nullable: manual ``writer`` records have no source artifact).
    artifact_version_id: Mapped[Optional[int]] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        UniqueConstraint("novel_id", "record_type", "name"),
    )

    # Relationships
    novel: Mapped["Novel"] = relationship("Novel", back_populates="canon_records")

    def __repr__(self) -> str:
        return (
            f"<CanonRecord id={self.id!r} novel_id={self.novel_id!r} "
            f"record_type={self.record_type!r} name={self.name!r}>"
        )
