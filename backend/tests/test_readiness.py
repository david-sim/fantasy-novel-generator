import pytest

from app.services.readiness import checklist_for, final_check


def test_checklist_traditional():
    items = checklist_for("traditional")
    names = [i["item"] for i in items]
    assert "query letter" in names
    assert "manuscript formatting" in names
    assert all(i["status"] == "incomplete" for i in items)


def test_checklist_independent():
    items = checklist_for("independent")
    names = [i["item"] for i in items]
    assert "cover design" in names
    assert "back matter" in names


def test_checklist_unknown_route_raises():
    with pytest.raises(ValueError):
        checklist_for("nope")


def test_final_check_ready_only_when_all_complete():
    route = "traditional"
    all_items = [i["item"] for i in checklist_for(route)]
    result = final_check(route, "v3", completed=all_items)
    assert result["ready"] is True


def test_final_check_not_ready_with_unresolved():
    route = "traditional"
    all_items = [i["item"] for i in checklist_for(route)]
    result = final_check(route, "v3", completed=all_items, unresolved=["cover art unlicensed"])
    assert result["ready"] is False
    assert result["unresolved"] == ["cover art unlicensed"]
