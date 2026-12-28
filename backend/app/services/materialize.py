"""Accept-time materialization of the ``plan`` and ``canon`` documents.

docs/ARCHITECTURE.md §4.7 (v0.4/v0.5, ADR-014/ADR-015): the ``plan`` and
``canon`` artifacts remain the downstream-feed containers, but Accepting them
must *also* produce addressable, navigable rows:

- an accepted ``plan`` carries an ordered chapter grid (``outline`` /
  ``chapter_grid`` entries) which is materialized into ``Chapter`` slot rows
  (``materialize_plan_slots``); the upsert is idempotent and never destroys
  existing ``content``/``summary`` — a revised plan keeps drafted prose;
- an accepted ``canon`` document carries typed records which materialize by
  their ``type``: ``character`` -> ``Character``, ``creature`` -> ``Creature``,
  every other type -> ``CanonRecord`` (``materialize_canon_records``).

The parsers are deliberately tolerant: the artifact content is untrusted
author/agent data (NFR-006) and a non-JSON or oddly shaped document must
never fail the version write it rides along with — the caller skips
materialization in that case.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import (
    ARTIFACT_VERSION_STATUSES,
    CanonRecord,
    Chapter,
    Character,
    Creature,
)

logger = logging.getLogger(__name__)

# Slot fields the plan grid may name per chapter entry (ARCH §4.7.4).
_SLOT_TEXT_FIELDS = ("title", "pov", "tense", "goal", "obstacle", "outcome")

# Keys under which a proposal may nest its attribute dict (tolerant read).
_NESTED_FIELD_KEYS = ("fields", "attributes", "details", "content")


def parse_document(content: Any) -> dict | list | None:
    """Parse artifact content into a JSON document, or ``None`` when not JSON.

    Plain-text artifacts (a hand-written canon note, a brief) are valid
    accepted content but carry no grid/records; they return ``None`` so the
    caller skips materialization without failing the version write.
    """
    if isinstance(content, (dict, list)):
        return content
    if not isinstance(content, str) or not content.strip():
        return None
    try:
        doc = json.loads(content)
    except (ValueError, TypeError):
        return None
    return doc if isinstance(doc, (dict, list)) else None


def _clean_text(value: Any) -> str | None:
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _coerce_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


# ---------------------------------------------------------------------------
# Plan -> Chapter slot rows (ADR-014)
# ---------------------------------------------------------------------------


def plan_grid_entries(plan_doc: Any) -> list[dict]:
    """Ordered chapter-grid entries of an accepted plan document.

    Reads the ``outline`` key (the story_architect output schema), then the
    ``chapter_grid``/``chapters`` aliases the UI may serialize, then a bare
    list. Non-dict entries are skipped.
    """
    doc = plan_doc if isinstance(plan_doc, (dict, list)) else parse_document(plan_doc)
    if isinstance(doc, list):
        return [entry for entry in doc if isinstance(entry, dict)]
    if not isinstance(doc, dict):
        return []
    for key in ("outline", "chapter_grid", "chapters"):
        value = doc.get(key)
        if isinstance(value, list) and value:
            return [entry for entry in value if isinstance(entry, dict)]
    return []


def _entry_fields(entry: dict) -> dict[str, Any]:
    """Slot-column values extracted from one grid entry (all optional)."""
    values: dict[str, Any] = {}
    for field in _SLOT_TEXT_FIELDS:
        text = _clean_text(entry.get(field))
        if text is not None:
            values[field] = text
    target = _coerce_int(entry.get("word_count_target"))
    if target is not None:
        values["word_count_target"] = target
    beats = _clean_text(entry.get("beat_outline")) or _clean_text(entry.get("beats"))
    if beats is not None:
        values["beat_outline"] = beats
    return values


def materialize_plan_slots(session: Session, novel_id: int, plan_doc: Any) -> int:
    """Upsert ``Chapter`` slot rows from an accepted plan (idempotent).

    Slots key on ``(novel_id, chapter_number)``; an entry without a usable
    ``chapter_number`` takes its 1-based position in the grid. Existing rows
    keep ``content``/``summary`` untouched — only slot columns are refreshed —
    so accepting a revised plan never wipes drafted prose. Returns the number
    of grid entries applied (``0`` for a non-JSON or grid-less document).
    """
    entries = plan_grid_entries(plan_doc)
    if not entries:
        return 0
    applied = 0
    for index, entry in enumerate(entries, start=1):
        number = _coerce_int(entry.get("chapter_number")) or index
        chapter = session.scalar(
            select(Chapter).where(Chapter.novel_id == novel_id, Chapter.chapter_number == number)
        )
        if chapter is None:
            chapter = Chapter(novel_id=novel_id, chapter_number=number)
            session.add(chapter)
        values = _entry_fields(entry)
        if "title" not in values and chapter.title is None:
            values["title"] = f"Chapter {number}"
        for field, value in values.items():
            setattr(chapter, field, value)
        applied += 1
    session.commit()
    return applied


# ---------------------------------------------------------------------------
# Canon -> typed records (ADR-015)
# ---------------------------------------------------------------------------


def _record_attributes(record: dict) -> dict[str, Any]:
    """Flat lookup over the record plus any nested attribute dict."""
    merged: dict[str, Any] = {}
    for key in _NESTED_FIELD_KEYS:
        nested = record.get(key)
        if isinstance(nested, dict):
            for nk, nv in nested.items():
                merged.setdefault(str(nk).lower(), nv)
    for k, v in record.items():
        merged[str(k).lower()] = v
    return merged


def _flatten_text(value: Any) -> str | None:
    """Render a record's free-form ``content`` (str/dict/list) as plain text."""
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, dict):
        lines = []
        for k, v in value.items():
            rendered = _flatten_text(v)
            if rendered:
                lines.append(f"{str(k).replace('_', ' ').title()}: {rendered}")
        return "\n".join(lines) or None
    if isinstance(value, list):
        lines = [rendered for item in value if (rendered := _flatten_text(item))]
        return "\n".join(f"- {line}" for line in lines) or None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def canon_records_from_document(doc: Any) -> list[dict]:
    """Proposed canon records of an accepted canon document."""
    parsed = doc if isinstance(doc, (dict, list)) else parse_document(doc)
    if isinstance(parsed, list):
        return [record for record in parsed if isinstance(record, dict)]
    if isinstance(parsed, dict):
        records = parsed.get("records")
        if isinstance(records, list):
            return [record for record in records if isinstance(record, dict)]
    return []


def _status_of(record: dict) -> str:
    raw = _clean_text(record.get("suggested_status") or record.get("status"))
    if raw is None:
        return "provisional"
    normalized = raw.lower()
    if normalized == "proposed":
        return "provisional"
    return normalized if normalized in ARTIFACT_VERSION_STATUSES else "provisional"


def _get_or_named(session: Session, model, novel_id: int, name: str):
    return session.scalar(select(model).where(model.novel_id == novel_id, model.name == name))


def _apply_fields(instance, values: dict[str, Any]) -> None:
    for field, value in values.items():
        if value is not None:
            setattr(instance, field, value)


def _character_values(record: dict) -> dict[str, Any]:
    attrs = _record_attributes(record)
    abilities = attrs.get("abilities")
    arc = _clean_text(attrs.get("arc_summary")) or _clean_text(attrs.get("arc"))
    # The UI's accepted canon document carries the record body in ``content``
    # (world_and_cast_builder emits {type, name, content, ...}); fall back to
    # it so a materialized Character is never navigable-but-empty, mirroring
    # the creature -> lore_description fallback below.
    backstory = _clean_text(attrs.get("backstory")) or _flatten_text(record.get("content"))
    return {
        "role": _clean_text(attrs.get("role")) or _clean_text(attrs.get("role_type")),
        "backstory": backstory,
        "personality": _clean_text(attrs.get("personality")),
        "abilities": _flatten_text(abilities) if abilities is not None else None,
        "arc_summary": arc,
    }


def _creature_values(record: dict) -> dict[str, Any]:
    attrs = _record_attributes(record)
    traits = attrs.get("magical_traits") or attrs.get("traits") or attrs.get("abilities")
    lore = _clean_text(attrs.get("lore_description")) or _clean_text(attrs.get("lore")) or _flatten_text(record.get("content"))
    return {
        "species_type": _clean_text(attrs.get("species_type")) or _clean_text(attrs.get("species")),
        "ecology": _clean_text(attrs.get("ecology")),
        "magical_traits": _flatten_text(traits) if traits is not None else None,
        "lore_description": lore,
    }


def materialize_canon_records(
    session: Session,
    novel_id: int,
    owner_id: str,
    canon_doc: Any,
    *,
    artifact_version_id: int | None = None,
) -> dict[str, int]:
    """Materialize typed rows for each record of an accepted canon document.

    ``character`` -> ``Character``, ``creature`` -> ``Creature``, anything
    else -> ``CanonRecord``. Upserts key on ``(novel_id, name)`` /
    ``(novel_id, record_type, name)`` so repeated Accepts of the same or a
    revised document stay idempotent; agent-written rows carry
    ``provenance="agent"``. Records without a name are skipped. Returns the
    per-store counts of applied records.
    """
    records = canon_records_from_document(canon_doc)
    counts = {"characters": 0, "creatures": 0, "canon_records": 0}
    for record in records:
        name = _clean_text(record.get("name")) or _flatten_text(record.get("title"))
        if not name:
            continue
        rtype = (_clean_text(record.get("type")) or _clean_text(record.get("record_type")) or "other").lower()
        if rtype == "character":
            existing = _get_or_named(session, Character, novel_id, name)
            row = existing or Character(novel_id=novel_id, name=name)
            _apply_fields(row, _character_values(record))
            session.add(row)
            counts["characters"] += 1
        elif rtype == "creature":
            existing = _get_or_named(session, Creature, novel_id, name)
            row = existing or Creature(novel_id=novel_id, name=name)
            _apply_fields(row, _creature_values(record))
            session.add(row)
            counts["creatures"] += 1
        else:
            existing = session.scalar(
                select(CanonRecord).where(
                    CanonRecord.novel_id == novel_id,
                    CanonRecord.record_type == rtype,
                    CanonRecord.name == name,
                )
            )
            content = _flatten_text(record.get("content"))
            if content is None:
                attrs = _record_attributes(record)
                content = _flatten_text(attrs.get("description")) or _flatten_text(attrs.get("details"))
            if existing is None:
                session.add(
                    CanonRecord(
                        novel_id=novel_id,
                        owner_id=owner_id,
                        record_type=rtype,
                        name=name,
                        content=content,
                        status=_status_of(record),
                        provenance="agent",
                        artifact_version_id=artifact_version_id,
                    )
                )
            else:
                existing.content = content if content is not None else existing.content
                existing.status = _status_of(record)
                existing.artifact_version_id = artifact_version_id or existing.artifact_version_id
            counts["canon_records"] += 1
    if any(counts.values()):
        session.commit()
    return counts
