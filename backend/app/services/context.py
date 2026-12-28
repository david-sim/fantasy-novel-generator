"""Server-side compact-context assembly (ADR-020, docs/ARCHITECTURE.md §4.8.2).

``build_context_manifest(novel_id, agent_id, mode, chapter_id)`` is the *single*
enforcement point for the NFR-014 token budgets. The agent tasks call it before
the provider call; it replaces the old full-body ``tasks._approved_context`` +
unbounded ``tasks._retrieve_canon`` inlining, so a large canon/brief/plan can
never blow the assembled-context cap:

* ``digest``    — established facts: approved brief fields, a *name | type |
  status* index of the typed canon stores (never record bodies) and the
  materialized plan slots. Target ≤2,000 tokens, hard cap 4,000.
* ``retrieved`` — typed top-K=8 canon bodies via ``app.agents.retrieval``
  (owner/project-filtered, NFR-006). digest + bodies ≤8,000 tokens.
* ``chapter``   — the selected chapter's manuscript excerpt, ≤8,000 tokens.
* ``total``     — ≤16,000 tokens.

Fold invariant (REQ-044 / ADR-019): the assembler reads only artifacts, typed
records, chapter rows and novel fields — it has **no input path to the
clarification transcript**. Transcript-shaped ``Q:``/``A:`` lines and vectors
tagged as a Q/A store are dropped defensively, so raw-Q/A tokens in the assembled
context are always 0.

Graceful truncation (NFR-015) sheds in the order digest (trimmed to its own cap,
the brief block never dropped) → retrieved (lowest relevance first) → manuscript
excerpt. Every shed is recorded in the ``manifest`` (versions used,
included/truncated/excluded, token counts vs caps, ``degraded``) together with an
author-visible ``exclusion_note``. Budgets are server-side constants/env config,
never client-supplied (NFR-014).
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.agents.prompts import get_context_contract, get_context_contract_version
from app.agents.retrieval import retrieve
from app.db.models import CanonRecord, Chapter, Character, Creature, Novel, WorkflowStage
from app.services.artifacts import resolve_approved_version
from app.services.materialize import parse_document

logger = logging.getLogger(__name__)

# Shape version of the assembled manifest (stored on AgentRun.input_manifest).
CONTEXT_MANIFEST_VERSION = "1"

# ---------------------------------------------------------------------------
# Budgets (NFR-014): server-side defaults, overridable only through the
# deployment environment. No API accepts a client-supplied budget.
# ---------------------------------------------------------------------------

CHARS_PER_TOKEN = 4


def _env_int(name: str, default: int) -> int:
    """Positive int from the environment, falling back to ``default``."""
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        logger.warning("Ignoring non-integer %s=%r; using %s.", name, raw, default)
        return default
    return value if value > 0 else default


DIGEST_TARGET_TOKENS = _env_int("CONTEXT_DIGEST_TARGET_TOKENS", 2000)
DIGEST_CAP_TOKENS = _env_int("CONTEXT_DIGEST_CAP_TOKENS", 4000)
RETRIEVED_GROUP_CAP_TOKENS = _env_int("CONTEXT_RETRIEVED_GROUP_CAP_TOKENS", 8000)
CHAPTER_CAP_TOKENS = _env_int("CONTEXT_CHAPTER_CAP_TOKENS", 8000)
TOTAL_CAP_TOKENS = _env_int("CONTEXT_TOTAL_CAP_TOKENS", 16000)
RETRIEVAL_TOP_K = _env_int("CONTEXT_RETRIEVAL_TOP_K", 8)

# Character caps for individual digest values: compact *fields*, not documents.
BRIEF_FIELD_CHAR_CAP = 240
BRIEF_DOC_CHAR_CAP = 720
RETRIEVED_BODY_CHAR_CAP = 1200
RETRIEVAL_QUERY_INSTRUCTION_CHARS = 160
# With less room left than this, a canon body is excluded rather than cut to a stub.
MIN_RETRIEVED_BODY_TOKENS = 60

# Artifact kinds whose resolved version feeds the established-facts digest.
DIGEST_ARTIFACT_KINDS = ("brief", "canon", "plan")

# Per-agent typed retrieval scopes, moved out of ``tasks.py`` so retrieval is
# budgeted in one place. Keys are ``app.agents.retrieval.RETRIEVAL_KINDS``.
_RETRIEVAL_QUERIES: dict[str, dict[str, str]] = {
    "brief_coach": {},
    "world_and_cast_builder": {
        "world": "geography factions history",
        "magic": "magic rules limitations cost",
        "creature": "creature abilities ecology",
    },
    "story_architect": {
        "world": "locations factions",
        "character": "character arcs",
        "timeline": "history",
    },
    "drafting_partner": {
        "world": "setting geography",
        "magic": "magic rules",
        "creature": "creature abilities threat",
        "character": "character voice backstory",
        "timeline": "chronology",
    },
    "story_editor": {
        "world": "locations",
        "magic": "magic rules",
        "character": "characters",
        "timeline": "chronology",
    },
}

# Transcript guard (REQ-044): a ``Q:``/``A:`` line is never assembled context and
# vectors tagged as a Q/A store are never a retrieval source.
_TRANSCRIPT_LINE = re.compile(r"^\s*(?:q|a|question|answer)\s*:", re.IGNORECASE)
_TRANSCRIPT_METADATA_VALUES = frozenset({"qa", "qa_history", "q_a", "transcript", "clarification"})


def estimate_tokens(text: str | None) -> int:
    """Deterministic estimator ``ceil(chars / 4)`` (ARCH §4.8.2).

    Informational budgeting only — the *actual* provider tokens land in the
    usage ledger (REQ-021/026).
    """
    if not text:
        return 0
    return math.ceil(len(text) / CHARS_PER_TOKEN)


def budget_chars(tokens: int) -> int:
    """Character count corresponding to ``tokens`` under :func:`estimate_tokens`."""
    return max(0, int(tokens) * CHARS_PER_TOKEN)


def _truncate_to_tokens(text: str, tokens: int) -> str:
    """Cut ``text`` so :func:`estimate_tokens` of the result stays ≤ ``tokens``.

    The ellipsis is part of the budget (it costs a character), so the cut leaves
    room for it — a truncated block can never tip its own cap over.
    """
    limit = budget_chars(tokens)
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 1)].rstrip() + "…"


def budgets() -> dict[str, Any]:
    """The server-side budget snapshot recorded in every manifest."""
    return {
        "digest_target_tokens": DIGEST_TARGET_TOKENS,
        "digest_cap_tokens": DIGEST_CAP_TOKENS,
        "retrieved_group_cap_tokens": RETRIEVED_GROUP_CAP_TOKENS,
        "chapter_cap_tokens": CHAPTER_CAP_TOKENS,
        "total_cap_tokens": TOTAL_CAP_TOKENS,
        "retrieval_top_k": RETRIEVAL_TOP_K,
        "token_estimator": f"ceil(chars/{CHARS_PER_TOKEN})",
    }


def _clip(text: Any, limit: int) -> str:
    """Collapse whitespace and hard-cap at ``limit`` characters."""
    collapsed = " ".join(str(text).split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: max(0, limit - 1)].rstrip() + "…"


def _render(value: Any) -> str | None:
    """Render one JSON value as compact plain text (empty/None → ``None``)."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, dict):
        parts = []
        for key, item in value.items():
            rendered = _render(item)
            if rendered:
                parts.append(f"{str(key).replace('_', ' ')}: {rendered}")
        return "; ".join(parts) or None
    if isinstance(value, (list, tuple)):
        return ", ".join(part for part in (_render(item) for item in value) if part) or None
    return None


def _strip_transcript(text: str) -> tuple[str, int]:
    """Drop ``Q:``/``A:`` lines; return ``(kept_text, dropped_line_count)``."""
    if not text:
        return "", 0
    lines = text.splitlines()
    kept = [line for line in lines if not _TRANSCRIPT_LINE.match(line)]
    return "\n".join(kept).strip(), len(lines) - len(kept)


def _is_transcript_source(*values: Any) -> bool:
    """Whether a retrieval scope/metadata value names the retired Q/A store."""
    for value in values:
        if isinstance(value, str) and value.strip().lower() in _TRANSCRIPT_METADATA_VALUES:
            return True
    return False


# ---------------------------------------------------------------------------
# Digest blocks (brief fields → canon index → plan slots)
# ---------------------------------------------------------------------------


def _brief_entries(content: Any) -> tuple[list[dict[str, str]], int]:
    """Approved brief as compact ``field: value`` lines, plus dropped transcript lines.

    A JSON document renders one line per non-empty field (each value capped to
    ``BRIEF_FIELD_CHAR_CAP``); a plain-text brief renders as one capped ``brief``
    line. ``Q:``/``A:`` lines are dropped — the fold lives in the fields, never
    as a transcript (REQ-044).
    """
    dropped = 0
    entries: list[dict[str, str]] = []
    doc = content if isinstance(content, (dict, list)) else parse_document(content)
    if isinstance(doc, dict):
        for key, value in doc.items():
            rendered = _render(value)
            if not rendered:
                continue
            rendered, cut = _strip_transcript(rendered)
            dropped += cut
            if not rendered:
                continue
            entries.append({"ref": f"brief:{key}", "text": f"{key}: {_clip(rendered, BRIEF_FIELD_CHAR_CAP)}"})
        return entries, dropped
    text = content if isinstance(content, str) else (_render(doc) or "")
    text, cut = _strip_transcript(text or "")
    dropped += cut
    if text.strip():
        entries.append({"ref": "brief", "text": f"brief: {_clip(text, BRIEF_DOC_CHAR_CAP)}"})
    return entries, dropped


def _novel_brief_fields(session: Session, novel_id: int) -> dict[str, str]:
    """The novel's own brief fields — the digest fallback with no accepted brief."""
    novel = session.get(Novel, novel_id)
    if novel is None:
        return {}
    fields: dict[str, str] = {}
    for name in ("title", "genre", "tone", "themes", "synopsis"):
        value = getattr(novel, name, None)
        if isinstance(value, str) and value.strip():
            fields[name] = value.strip()
        elif value is not None and not isinstance(value, str) and str(value).strip():
            fields[name] = str(value)
    return fields


def _canon_stage_approved(session: Session, novel_id: int) -> bool:
    stage = session.scalar(
        select(WorkflowStage).where(
            WorkflowStage.novel_id == novel_id,
            WorkflowStage.stage_type == "world_and_cast",
        )
    )
    return stage is not None and stage.status == "approved"


def _canon_index(session: Session, novel_id: int) -> list[dict[str, str]]:
    """One ``name | type | status`` line per typed record — bodies never appear.

    The same source as the World & Cast overview (§4.7.5/§4.8.4): ``Character`` +
    ``Creature`` + ``CanonRecord``. Character/creature rows carry no own status
    column, so their status follows the ``world_and_cast`` approval (approved
    canon vs. materialized-but-pending); ``CanonRecord`` rows report their own.
    """
    derived = "approved" if _canon_stage_approved(session, novel_id) else "provisional"
    entries: list[dict[str, str]] = []
    for model, rtype in ((Character, "character"), (Creature, "creature")):
        for row in session.scalars(select(model).where(model.novel_id == novel_id).order_by(model.id)):
            entries.append({"ref": row.name, "name": row.name, "type": rtype, "status": derived})
    for row in session.scalars(select(CanonRecord).where(CanonRecord.novel_id == novel_id).order_by(CanonRecord.id)):
        entries.append(
            {
                "ref": row.name,
                "name": row.name,
                "type": row.record_type or "other",
                "status": row.status or derived,
            }
        )
    for entry in entries:
        entry["text"] = f"{entry['name']} | {entry['type']} | {entry['status']}"
    return entries


def _plan_entries(session: Session, novel_id: int) -> list[dict[str, Any]]:
    """Materialized chapter slots — structure only, no prose (§4.8.2 item 3)."""
    entries: list[dict[str, Any]] = []
    for row in session.scalars(select(Chapter).where(Chapter.novel_id == novel_id).order_by(Chapter.chapter_number)):
        title = _clip(row.title or "Untitled", 80)
        target = row.word_count_target if row.word_count_target else "-"
        entries.append(
            {
                "ref": f"chapter {row.chapter_number}",
                "name": title,
                "chapter_number": row.chapter_number,
                "text": f"{row.chapter_number} | {title} | {row.pov or '-'} | {row.tense or '-'} | {target}",
            }
        )
    return entries


# Digest shed priority: 0 = never shed (brief), 2 = shed first (plan slots are the
# least durable "established fact"), then the canon index (1).
_SECTION_PRIORITY = {"brief": 0, "canon": 1, "plan": 2}
_SECTION_HEADER = {
    "brief": "# Established brief",
    "canon": "# Canon index (name | type | status)",
    "plan": "# Plan slots (chapter | title | pov | tense | target words)",
}


def _digest_lines(brief: list[dict], canon: list[dict], plan: list[dict]) -> list[dict[str, Any]]:
    """The ordered digest lines, each tagged with its section and shed priority."""
    lines: list[dict[str, Any]] = []
    for section, entries in (("brief", brief), ("canon", canon), ("plan", plan)):
        if not entries:
            continue
        lines.append({"section": section, "ref": _SECTION_HEADER[section], "text": _SECTION_HEADER[section], "header": True, "priority": _SECTION_PRIORITY[section]})
        lines.extend(
            {"section": section, "ref": entry["ref"], "text": entry["text"], "header": False, "priority": _SECTION_PRIORITY[section]}
            for entry in entries
        )
    return lines


def _fit_digest(lines: list[dict[str, Any]], cap_tokens: int) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Bound the digest to ``cap_tokens`` → ``(text, kept, truncated, excluded)``.

    Overflow sheds plan slots, then canon index lines (last one first); the brief
    block is never shed. If the brief block *alone* still exceeds the cap the
    digest text is cut to the cap — trimmed, never silently emptied (NFR-015).
    """
    kept = list(lines)

    def render(rows: list[dict[str, Any]]) -> str:
        return "\n".join(row["text"] for row in rows)

    excluded: list[dict[str, Any]] = []
    while estimate_tokens(render(kept)) > cap_tokens:
        droppable = [i for i, row in enumerate(kept) if row["priority"] > 0 and not row["header"]]
        if not droppable:
            break
        index = max(droppable, key=lambda i: (kept[i]["priority"], i))
        dropped = kept.pop(index)
        excluded.append({"name": dropped["ref"], "section": dropped["section"], "reason": f"digest cap {cap_tokens} tokens"})
    # Drop any header left without entries beneath it.
    sections_kept = {row["section"] for row in kept if not row["header"]}
    kept = [row for row in kept if not row["header"] or row["section"] in sections_kept]

    truncated: list[dict[str, Any]] = []
    text = render(kept)
    if estimate_tokens(text) > cap_tokens:
        from_tokens = estimate_tokens(text)
        text = _truncate_to_tokens(text, cap_tokens)
        truncated.append(
            {
                "name": "digest",
                "section": "brief",
                "from_tokens": from_tokens,
                "to_tokens": estimate_tokens(text),
                "reason": f"digest cap {cap_tokens} tokens",
            }
        )
    return text, kept, truncated, excluded


# ---------------------------------------------------------------------------
# Typed canon retrieval (top-K, similarity-ordered, budget-bounded)
# ---------------------------------------------------------------------------


def _retrieval_candidates(novel_id: int, agent_id: str, instruction: str | None) -> tuple[list[dict[str, Any]], list[str]]:
    """Typed canon bodies for ``agent_id``, best similarity first.

    Returns ``(candidates, failed_kinds)``. A failing kind (e.g. the embedding
    provider is down) is reported, never fatal: an agent run must not be lost to
    optional context. Transcript-tagged hits are skipped outright (ADR-019).
    """
    queries = _RETRIEVAL_QUERIES.get(agent_id) or {}
    if not queries:
        return [], []
    extra = _clip(instruction or "", RETRIEVAL_QUERY_INSTRUCTION_CHARS)
    seen: dict[str, dict[str, Any]] = {}
    failed: list[str] = []
    for kind, keywords in queries.items():
        if _is_transcript_source(kind):
            continue
        query = f"{keywords} {extra}".strip()
        try:
            rows = retrieve(kind, query, novel_id, k=RETRIEVAL_TOP_K, max_chars=RETRIEVED_BODY_CHAR_CAP)
        except Exception as exc:  # noqa: BLE001 - best-effort context, never lose a run
            logger.warning("Canon retrieval degraded for novel_id=%s kind=%s: %s", novel_id, kind, type(exc).__name__)
            failed.append(kind)
            continue
        for position, row in enumerate(rows or []):
            metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
            if _is_transcript_source(kind, metadata.get("type"), metadata.get("kind"), metadata.get("collection")):
                continue
            body = str(row.get("text") or "").strip()
            if not body:
                continue
            name = str(metadata.get("name") or f"{kind}-{position + 1}")
            record = {
                "ref": str(row.get("id") or f"{kind}:{name}"),
                "name": name,
                "type": str(metadata.get("type") or kind),
                "status": str(metadata.get("status") or "established"),
                "kind": kind,
                "distance": float(row.get("distance") or 0.0),
                "text": body,
            }
            prior = seen.get(record["ref"])
            if prior is None or record["distance"] < prior["distance"]:
                seen[record["ref"]] = record
    return sorted(seen.values(), key=lambda record: record["distance"]), failed


def _fit_retrieved(
    candidates: list[dict[str, Any]],
    digest_tokens: int,
    *,
    group_cap_tokens: int = RETRIEVED_GROUP_CAP_TOKENS,
    top_k: int = RETRIEVAL_TOP_K,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], int, int]:
    """Bound digest+retrieved to ``group_cap_tokens`` over the top-K bodies.

    Returns ``(bodies, truncated, excluded, beyond_top_k, raw_qa_lines)``. The
    least relevant bodies are shed first; the body that no longer fits whole is
    truncated to the remaining room (or excluded if too little room is left).
    """
    ordered = sorted(candidates, key=lambda record: record["distance"])
    beyond_top_k = max(0, len(ordered) - top_k)
    bodies: list[dict[str, Any]] = []
    truncated: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    raw_qa_lines = 0
    used = digest_tokens
    for record in ordered[:top_k]:
        body, dropped = _strip_transcript(record["text"])
        raw_qa_lines += dropped
        if not body:
            excluded.append({"name": record["name"], "type": record["type"], "reason": "raw Q/A transcript content (REQ-044)"})
            continue
        tokens = estimate_tokens(body)
        room = group_cap_tokens - used
        if tokens <= room:
            bodies.append({**record, "text": body, "tokens": tokens, "truncated": False})
            used += tokens
            continue
        if room >= MIN_RETRIEVED_BODY_TOKENS:
            cut = _truncate_to_tokens(body, room)
            cut_tokens = estimate_tokens(cut)
            bodies.append({**record, "text": cut, "tokens": cut_tokens, "truncated": True, "from_tokens": tokens})
            used += cut_tokens
            truncated.append(
                {
                    "name": record["name"],
                    "section": "retrieved",
                    "from_tokens": tokens,
                    "to_tokens": cut_tokens,
                    "reason": f"digest+retrieved budget {group_cap_tokens} tokens",
                }
            )
            continue
        excluded.append({"name": record["name"], "type": record["type"], "reason": f"digest+retrieved budget {group_cap_tokens} tokens"})
    return bodies, truncated, excluded, beyond_top_k, raw_qa_lines


# ---------------------------------------------------------------------------
# Chapter block
# ---------------------------------------------------------------------------


def _chapter_for(session: Session, novel_id: int, chapter_id: int | None) -> Chapter | None:
    """Novel-scoped chapter row (a foreign id can never leak another novel)."""
    if not chapter_id:
        return None
    row = session.get(Chapter, chapter_id)
    if row is None or row.novel_id != novel_id or not (row.content or "").strip():
        return None
    return row


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def build_context_manifest(
    novel_id: int | None,
    agent_id: str,
    mode: str | None = None,
    chapter_id: int | None = None,
    *,
    instruction: str | None = None,
    session: Session | None = None,
) -> dict[str, Any]:
    """Assemble the budgeted downstream context and its manifest (§4.8.2).

    Returns ``{digest, retrieved, chapter, chapter_number, context_contract,
    manifest, exclusion_note}`` — all JSON-safe. ``manifest`` is what the worker
    persists on ``AgentRun.input_manifest`` and what
    ``GET /api/agent-runs/{id}`` returns.

    A missing novel, a missing artifact or an unreachable database degrades to an
    empty context rather than losing a run, and the manifest records why.
    ``instruction`` is the author's run instruction: it is *not* assembled into
    the context (the task passes it on its own) but it sharpens the retrieval
    query so the top-K bodies are the task-relevant ones.
    """
    contract = get_context_contract()
    if not novel_id:
        return _assembled(
            "",
            [],
            None,
            None,
            contract,
            _manifest(agent_id, mode, novel_id, chapter_id, note="No novel is attached to this run, so only the instruction and the context contract were sent."),
        )

    def _build(active: Session) -> dict[str, Any]:
        artifact_rows: list[dict[str, Any]] = []
        brief_source: Any = None
        for kind in DIGEST_ARTIFACT_KINDS:
            version = resolve_approved_version(novel_id, kind, session=active)
            if version is None:
                continue
            artifact_rows.append(_version_ref(version, kind))
            if kind == "brief":
                brief_source = version.content
        # Brief facts come from the accepted/current brief document; only when
        # nothing of the kind has been accepted do the novel's own fields stand
        # in (they are the same fields the brief stage edits).
        brief, brief_qa = _brief_entries(brief_source) if brief_source else ([], 0)
        if not brief:
            brief, brief_qa = _brief_entries(_novel_brief_fields(active, novel_id))
        canon = _canon_index(active, novel_id)
        plan = _plan_entries(active, novel_id)

        digest_text, kept_lines, digest_truncated, digest_excluded = _fit_digest(
            _digest_lines(brief, canon, plan), DIGEST_CAP_TOKENS
        )
        digest_tokens = estimate_tokens(digest_text)

        candidates, failed_kinds = _retrieval_candidates(novel_id, agent_id, instruction)
        bodies, retrieval_truncated, retrieval_excluded, beyond_top_k, body_qa = _fit_retrieved(candidates, digest_tokens)

        chapter_row = _chapter_for(active, novel_id, chapter_id)
        chapter_text = (chapter_row.content or "").strip() if chapter_row is not None else None
        chapter_number = chapter_row.chapter_number if chapter_row is not None else None
        chapter_ref = _chapter_ref(chapter_row)
        chapter_truncated: list[dict[str, Any]] = []
        chapter_tokens = estimate_tokens(chapter_text)
        if chapter_tokens > CHAPTER_CAP_TOKENS:
            chapter_truncated.append(
                {"name": chapter_ref, "section": "chapter", "from_tokens": chapter_tokens, "to_tokens": CHAPTER_CAP_TOKENS, "reason": f"chapter cap {CHAPTER_CAP_TOKENS} tokens"}
            )
            chapter_text = _truncate_to_tokens(chapter_text, CHAPTER_CAP_TOKENS)
            chapter_tokens = estimate_tokens(chapter_text)

        # Total cap (NFR-015): shed retrieved bodies (lowest relevance first),
        # then cut the manuscript excerpt. The digest survives.
        retrieved_tokens = sum(int(body["tokens"]) for body in bodies)
        total = digest_tokens + retrieved_tokens + chapter_tokens
        if total > TOTAL_CAP_TOKENS:
            need = total - TOTAL_CAP_TOKENS
            freed = 0
            while need - freed > 0 and bodies:
                dropped = bodies.pop()
                freed += int(dropped["tokens"])
                retrieval_excluded.append(
                    {"name": dropped["name"], "type": dropped["type"], "reason": f"total context budget {TOTAL_CAP_TOKENS} tokens"}
                )
            retrieved_tokens = sum(int(body["tokens"]) for body in bodies)
            total = digest_tokens + retrieved_tokens + chapter_tokens
            if total > TOTAL_CAP_TOKENS and chapter_text is not None:
                room = max(0, TOTAL_CAP_TOKENS - digest_tokens - retrieved_tokens)
                from_tokens = chapter_tokens
                chapter_text = _truncate_to_tokens(chapter_text, room) if room else None
                chapter_tokens = estimate_tokens(chapter_text)
                total = digest_tokens + retrieved_tokens + chapter_tokens
                chapter_truncated.append(
                    {"name": chapter_ref, "section": "chapter", "from_tokens": from_tokens, "to_tokens": chapter_tokens, "reason": f"total context budget {TOTAL_CAP_TOKENS} tokens"}
                )

        included = [
            {"name": body["name"], "type": body["type"], "status": body["status"], "tokens": int(body["tokens"]), "source": "retrieved"}
            for body in bodies
        ] + [
            {"name": row["ref"], "type": row["section"], "status": "index", "tokens": estimate_tokens(row["text"]), "source": "digest"}
            for row in kept_lines
            if not row["header"]
        ]
        truncated = digest_truncated + retrieval_truncated + chapter_truncated
        excluded = digest_excluded + retrieval_excluded
        note = _exclusion_note(excluded, truncated, chapter_truncated, beyond_top_k, failed_kinds)
        manifest = _manifest(
            agent_id,
            mode,
            novel_id,
            chapter_id,
            artifacts=artifact_rows,
            tokens={"digest": digest_tokens, "retrieved": retrieved_tokens, "chapter": chapter_tokens, "total": total},
            included=included,
            truncated=truncated,
            excluded=excluded,
            counts={"brief_fields": len(brief), "canon_records": len(canon), "plan_slots": len(plan)},
            chapter={"chapter_id": chapter_id, "chapter_number": chapter_number, "requested": chapter_id is not None, "found": chapter_row is not None},
            retrieval={"top_k": RETRIEVAL_TOP_K, "beyond_top_k": beyond_top_k, "failed_kinds": failed_kinds, "candidates": len(candidates)},
            note=note,
            raw_qa_lines=brief_qa + body_qa,
        )
        return _assembled(digest_text, bodies, chapter_text, chapter_number, contract, manifest)

    if session is not None:
        return _build(session)
    from app.db.models import engine

    try:
        with Session(engine) as owned:
            return _build(owned)
    except SQLAlchemyError as exc:  # never lose a run to optional context
        logger.warning("Context assembly degraded for novel_id=%s agent=%s: %s", novel_id, agent_id, type(exc).__name__)
        return _assembled(
            "",
            [],
            None,
            None,
            contract,
            _manifest(
                agent_id,
                mode,
                novel_id,
                chapter_id,
                retrieval={"top_k": RETRIEVAL_TOP_K, "beyond_top_k": 0, "failed_kinds": ["context-store"], "candidates": 0},
                note="Story context was unavailable; the run continued with the instruction and the context contract only.",
            ),
        )


def context_inputs(
    assembled: dict[str, Any],
    *,
    include: tuple[str, ...] = ("digest", "retrieved", "chapter", "context_contract"),
) -> dict[str, Any]:
    """Map an assembled context onto the run-input keys declared in prompts.json.

    Empty blocks are omitted so an agent can tell "nothing established" from
    "not supplied". ``chapter`` lands on ``manuscript_context`` (the key the
    drafting/editing prompts already read) and retrieved bodies are reduced to
    their ``name``/``type``/``status``/``text`` fields — no internal accounting
    is sent to the provider.
    """
    key_map = {
        "digest": "context_digest",
        "retrieved": "retrieved_canon",
        "chapter": "manuscript_context",
        "context_contract": "context_contract",
    }
    inputs: dict[str, Any] = {}
    for block in include:
        if block not in key_map:
            continue
        value = assembled.get(block)
        if block == "retrieved":
            value = [
                {field: body[field] for field in ("name", "type", "status", "text") if field in body}
                for body in (value or [])
            ]
        if value:
            inputs[key_map[block]] = value
    return inputs


# ---------------------------------------------------------------------------
# Internals
# ---------------------------------------------------------------------------


def _assembled(digest: str, retrieved: list[dict[str, Any]], chapter: str | None, chapter_number: int | None, contract: str, manifest: dict[str, Any]) -> dict[str, Any]:
    return {
        "digest": digest or "",
        "retrieved": retrieved,
        "chapter": chapter,
        "chapter_number": chapter_number,
        "context_contract": contract,
        "manifest": manifest,
        "exclusion_note": manifest.get("exclusion_note"),
    }


def _version_ref(version: Any, kind: str) -> dict[str, Any]:
    return {
        "kind": kind,
        "artifact_id": version.artifact_id,
        "version_id": version.id,
        "version_number": version.version_number,
        "origin": version.origin,
        "approval_status": version.approval_status,
    }


def _chapter_ref(row: Chapter | None) -> str:
    if row is None:
        return "chapter"
    title = f": {_clip(row.title or '', 60)}" if row.title else ""
    return f"Chapter {row.chapter_number}{title}"


def _join_note_parts(parts: list[str]) -> str:
    parts = [part for part in parts if part]
    if not parts:
        return ""
    if len(parts) == 1:
        return parts[0][0].upper() + parts[0][1:]
    head = ", ".join(parts[:-1])
    return head[0].upper() + head[1:] + f" and {parts[-1]}"


def _exclusion_note(
    excluded: list[dict[str, Any]],
    truncated: list[dict[str, Any]],
    chapter_truncated: list[dict[str, Any]],
    beyond_top_k: int,
    failed_kinds: list[str],
) -> str | None:
    """The author-visible degradation note (NFR-015), e.g.

    ``"3 canon records excluded and Chapter 3: The Crossing truncated to fit the
    context budget (16,000 tokens)."``
    """
    digest_dropped = [row for row in excluded if row.get("section")]
    record_dropped = [row for row in excluded if not row.get("section")]
    bodies_cut = [row for row in truncated if row.get("section") == "retrieved"]
    digest_cut = [row for row in truncated if row.get("section") == "brief" and row.get("name") == "digest"]
    parts: list[str] = []
    if record_dropped:
        parts.append(f"{len(record_dropped)} canon record{'s' if len(record_dropped) != 1 else ''} excluded")
    if digest_dropped:
        parts.append(f"{len(digest_dropped)} digest line{'s' if len(digest_dropped) != 1 else ''} omitted")
    if bodies_cut:
        parts.append(f"{len(bodies_cut)} canon record{'s' if len(bodies_cut) != 1 else ''} truncated")
    for row in chapter_truncated:
        parts.append(f"{row['name']} truncated")
    if digest_cut:
        parts.append("the facts digest was trimmed")
    if beyond_top_k:
        parts.append(f"{beyond_top_k} record{'s' if beyond_top_k != 1 else ''} fell outside the top-{RETRIEVAL_TOP_K} retrieval")
    if failed_kinds:
        parts.append(f"canon retrieval was unavailable for {', '.join(sorted(failed_kinds))}")
    if not parts:
        return None
    return _join_note_parts(parts) + f" to fit the context budget ({TOTAL_CAP_TOKENS:,} tokens)."


def _manifest(
    agent_id: str,
    mode: str | None,
    novel_id: int | None,
    chapter_id: int | None,
    *,
    artifacts: list[dict[str, Any]] | None = None,
    tokens: dict[str, int] | None = None,
    included: list[dict[str, Any]] | None = None,
    truncated: list[dict[str, Any]] | None = None,
    excluded: list[dict[str, Any]] | None = None,
    counts: dict[str, int] | None = None,
    chapter: dict[str, Any] | None = None,
    retrieval: dict[str, Any] | None = None,
    note: str | None = None,
    raw_qa_lines: int = 0,
) -> dict[str, Any]:
    """Build the ``ContextManifest`` record (extends the REQ-026 run metadata)."""
    token_counts = {"digest": 0, "retrieved": 0, "chapter": 0, "total": 0, **(tokens or {})}
    total = int(token_counts["total"])
    truncated = truncated or []
    excluded = excluded or []
    retrieval = {"top_k": RETRIEVAL_TOP_K, "beyond_top_k": 0, "failed_kinds": [], "candidates": 0, **(retrieval or {})}
    return {
        "version": CONTEXT_MANIFEST_VERSION,
        "agent_id": agent_id,
        "mode": mode,
        "novel_id": novel_id,
        "chapter_id": chapter_id,
        "contract_version": get_context_contract_version(),
        "budgets": budgets(),
        "artifacts": artifacts or [],
        "tokens": {
            "digest": int(token_counts["digest"]),
            "retrieved": int(token_counts["retrieved"]),
            "chapter": int(token_counts["chapter"]),
            "total": total,
            "headroom": max(0, TOTAL_CAP_TOKENS - total),
        },
        "digest": {
            "target_tokens": DIGEST_TARGET_TOKENS,
            "cap_tokens": DIGEST_CAP_TOKENS,
            "over_target": int(token_counts["digest"]) > DIGEST_TARGET_TOKENS,
            "counts": {"brief_fields": 0, "canon_records": 0, "plan_slots": 0, **(counts or {})},
        },
        "chapter": {"chapter_id": chapter_id, "requested": False, "found": False, **(chapter or {})},
        "included": included or [],
        "truncated": truncated,
        "excluded": excluded,
        "retrieval": retrieval,
        "total_tokens": total,
        "cap_tokens": TOTAL_CAP_TOKENS,
        "degraded": bool(truncated or excluded or retrieval["failed_kinds"]),
        "exclusion_note": note,
        # REQ-044/NFR-014 invariant: no raw clarification transcript is assembled.
        # Transcript-shaped lines were dropped (counted here), never carried over.
        "raw_qa_tokens": 0,
        "raw_qa_lines_dropped": int(raw_qa_lines),
    }


def manifest_is_json_safe(manifest: dict[str, Any]) -> bool:
    """Guard for the DB JSON column: plain JSON only, no ORM rows or sets."""
    json.dumps(manifest)
    return True
