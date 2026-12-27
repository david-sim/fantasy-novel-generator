import pytest

from app.agents import retrieval as r


def test_retrieve_maps_world(monkeypatch):
    calls = {}

    def fake(collection, query, k, where, max_chars):
        calls.update(collection=collection, query=query, k=k, where=where, max_chars=max_chars)
        return [{"text": "hit"}]

    monkeypatch.setattr(r, "search_lore", fake)
    hits = r.retrieve("world", "geography", 1)
    assert hits == [{"text": "hit"}]
    assert calls["where"] == {"novel_id": 1}
    assert calls["collection"] == r.COLLECTION_WORLD_LORE


def test_retrieve_magic_adds_type(monkeypatch):
    def fake(collection, query, k, where, max_chars):
        return where

    monkeypatch.setattr(r, "search_lore", fake)
    assert r.retrieve("magic", "rules", 1) == {"novel_id": 1, "type": "magic_rule"}


def test_retrieve_unknown_kind():
    with pytest.raises(ValueError):
        r.retrieve("nope", "q", 1)
