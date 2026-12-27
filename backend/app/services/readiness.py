from __future__ import annotations

CHECKLISTS: dict[str, list[str]] = {
    "traditional": [
        "query letter",
        "synopsis",
        "sample pages",
        "target recipients",
        "submission guidelines",
        "manuscript formatting",
        "permissions and rights",
    ],
    "independent": [
        "developmental edit",
        "line and copy edit",
        "cover design",
        "manuscript formatting",
        "metadata",
        "permissions and rights",
        "back matter",
    ],
}


def checklist_for(route: str) -> list[dict]:
    if route not in CHECKLISTS:
        raise ValueError(f"Unknown route '{route}'. Use 'traditional' or 'independent'.")
    return [{"item": item, "status": "incomplete", "notes": None} for item in CHECKLISTS[route]]


def final_check(route: str, manuscript_version: str, completed: list[str], unresolved: list[str] | None = None) -> dict:
    items = checklist_for(route)
    completed_set = set(completed)
    for item in items:
        if item["item"] in completed_set:
            item["status"] = "complete"
    unresolved = unresolved or []
    return {
        "route": route,
        "manuscript_version": manuscript_version,
        "ready": all(i["status"] == "complete" for i in items) and not unresolved,
        "checklist": items,
        "unresolved": unresolved,
    }
