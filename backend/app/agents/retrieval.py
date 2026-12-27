from __future__ import annotations

from typing import Any

from app.db.vector_store import (
    COLLECTION_CHARACTERS,
    COLLECTION_CREATURES,
    COLLECTION_WORLD_LORE,
    search_lore,
)

RETRIEVAL_KINDS: dict[str, dict[str, Any]] = {
    "world": {"collection": COLLECTION_WORLD_LORE, "type": None},
    "magic": {"collection": COLLECTION_WORLD_LORE, "type": "magic_rule"},
    "creature": {"collection": COLLECTION_CREATURES, "type": None},
    "character": {"collection": COLLECTION_CHARACTERS, "type": None},
    "relationship": {"collection": COLLECTION_CHARACTERS, "type": "character"},
    "timeline": {"collection": COLLECTION_WORLD_LORE, "type": "history"},
}


def retrieve(kind: str, query: str, novel_id: int, k: int = 5, max_chars: int = 700) -> list[dict[str, Any]]:
    spec = RETRIEVAL_KINDS.get(kind)
    if spec is None:
        raise ValueError(f"Unknown retrieval kind: {kind}")
    where: dict[str, Any] = {"novel_id": novel_id}
    if spec["type"]:
        where["type"] = spec["type"]
    return search_lore(spec["collection"], query, k=k, where=where, max_chars=max_chars)
