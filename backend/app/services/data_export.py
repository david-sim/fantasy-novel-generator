from __future__ import annotations

from sqlalchemy.orm import Session


def export_project(session: Session, novel) -> dict:
    chapters = sorted(novel.chapters, key=lambda c: c.chapter_number)
    return {
        "title": novel.title,
        "genre": novel.genre,
        "tone": novel.tone,
        "themes": novel.themes,
        "synopsis": novel.synopsis,
        "series_id": novel.series_id,
        "chapters": [{"chapter_number": c.chapter_number, "title": c.title, "content": c.content, "summary": c.summary, "pov": c.pov, "tense": c.tense, "word_count_target": c.word_count_target, "goal": c.goal, "obstacle": c.obstacle, "outcome": c.outcome} for c in chapters],
        "characters": [{"name": ch.name, "role": ch.role, "backstory": ch.backstory, "personality": ch.personality, "abilities": ch.abilities, "arc_summary": ch.arc_summary} for ch in novel.characters],
        "creatures": [{"name": cr.name, "species_type": cr.species_type, "ecology": cr.ecology, "magical_traits": cr.magical_traits, "lore_description": cr.lore_description} for cr in novel.creatures],
        "canon_records": [{"record_type": r.record_type, "name": r.name, "content": r.content, "status": r.status, "provenance": r.provenance} for r in getattr(novel, "canon_records", [])],
        "artifacts": [
            {"kind": a.kind, "current_version_number": a.current_version_number,
             "versions": [{"version_number": v.version_number, "content": v.content, "origin": v.origin, "approval_status": v.approval_status} for v in sorted(a.versions, key=lambda x: x.version_number)]}
            for a in novel.artifacts
        ],
        "stages": [{"stage_type": s.stage_type, "position": s.position, "status": s.status} for s in sorted(novel.stages, key=lambda x: x.position)],
    }
