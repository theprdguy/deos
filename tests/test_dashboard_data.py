from __future__ import annotations

from pathlib import Path

import yaml

from server.dashboard_data import (
    BOARD_STATUSES,
    list_dashboard_projects,
    load_project_blueprint,
    load_project_board,
    load_project_plan,
    load_ticket_detail,
)
from server.projects_registry import register_project


def _write_yaml(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump(data, allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )


def _ticket(ticket_id: str, status: str = "todo", **extra: object) -> dict:
    ticket = {
        "id": ticket_id,
        "owner": "CODEX",
        "status": status,
        "priority": "P2",
        "goal": f"{ticket_id} goal\nsecond line",
        "dod": [f"{ticket_id} dod"],
        "files": ["server/dashboard_data.py"],
    }
    ticket.update(extra)
    return ticket


def _write_queue(root: Path, tickets: list[dict]) -> Path:
    path = root / "devos" / "tasks" / "QUEUE.yaml"
    _write_yaml(path, {"version": "3.0", "tickets": tickets})
    return path


def _write_archive(root: Path, tickets: list[dict]) -> Path:
    path = root / "devos" / "tasks" / "ARCHIVE.yaml"
    _write_yaml(path, {"version": "3.0", "tickets": tickets})
    return path


def _write_plan(root: Path, data: dict) -> Path:
    path = root / "devos" / "plan.yaml"
    _write_yaml(path, data)
    return path


def test_list_dashboard_projects_includes_host_first_then_registry_projects(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [_ticket("T-HOST", "todo"), _ticket("T-HOST-DONE", "done")])

    alpha = host / "projects" / "alpha"
    beta = host / "projects" / "beta"
    _write_queue(alpha, [_ticket("T-ALPHA", "doing")])
    _write_queue(beta, [_ticket("T-BETA", "blocked"), _ticket("T-BETA-2", "todo")])
    register_project(host, "alpha", "projects/alpha")
    register_project(host, "beta", "projects/beta")

    rows = list_dashboard_projects(host)

    assert [row["name"] for row in rows] == ["dev-os", "alpha", "beta"]
    assert all(
        set(row) == {"name", "repo_path", "ok", "error", "counts", "total"} for row in rows
    )
    host_row = rows[0]
    assert host_row["ok"] is True
    assert host_row["error"] is None
    assert host_row["counts"]["todo"] == 1
    assert host_row["counts"]["done"] == 1
    assert host_row["total"] == 2

    beta_row = rows[2]
    assert beta_row["ok"] is True
    assert beta_row["counts"]["blocked"] == 1
    assert beta_row["counts"]["todo"] == 1
    assert beta_row["total"] == 2


def test_list_dashboard_projects_isolates_missing_queue_to_that_project(
    tmp_path: Path,
) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])
    valid = host / "projects" / "valid"
    _write_queue(valid, [_ticket("T-VALID", "todo")])
    (host / "projects" / "broken").mkdir(parents=True)
    register_project(host, "broken", "projects/broken")
    register_project(host, "valid", "projects/valid")

    rows = {row["name"]: row for row in list_dashboard_projects(host)}

    assert rows["broken"]["ok"] is False
    assert rows["broken"]["error"]
    assert rows["broken"]["total"] == 0
    assert rows["valid"]["ok"] is True
    assert rows["valid"]["error"] is None
    assert rows["valid"]["counts"]["todo"] == 1


def test_list_dashboard_projects_isolates_malformed_queue_to_that_project(
    tmp_path: Path,
) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])
    bad = host / "projects" / "bad"
    (bad / "devos" / "tasks").mkdir(parents=True)
    (bad / "devos" / "tasks" / "QUEUE.yaml").write_text("tickets: [\n", encoding="utf-8")
    register_project(host, "bad", "projects/bad")

    rows = {row["name"]: row for row in list_dashboard_projects(host)}

    assert rows["bad"]["ok"] is False
    assert rows["bad"]["error"]
    assert rows["bad"]["total"] == 0


def test_load_project_board_returns_status_columns_in_order_with_unknown_appended(
    tmp_path: Path,
) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket("T-TODO", "todo"),
            _ticket("T-DOING", "doing"),
            _ticket("T-CODE", "code_ready"),
            _ticket("T-PM", "needs_pm"),
            _ticket("T-BLOCK", "blocked"),
            _ticket("T-PARK", "parked"),
            _ticket("T-WEIRD", "weird"),
        ],
    )
    _write_archive(host, [_ticket("T-DONE", "done")])

    board = load_project_board(host, "dev-os")

    assert board is not None
    assert board["ok"] is True
    columns = board["columns"]
    assert [column["status"] for column in columns[:7]] == list(BOARD_STATUSES)
    assert [column["status"] for column in columns] == [*BOARD_STATUSES, "unknown"]
    unknown = next(column for column in columns if column["status"] == "unknown")
    assert [ticket["id"] for ticket in unknown["tickets"]] == ["T-WEIRD"]


def test_board_card_shape_and_goal_summary_first_nonempty_line(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket(
                "T-SUMMARY",
                "todo",
                owner="BUILDER",
                priority="P0",
                goal="\n\nFirst non-empty line\nSecond line",
            )
        ],
    )

    board = load_project_board(host, "dev-os")

    assert board is not None
    todo = next(column for column in board["columns"] if column["status"] == "todo")
    assert todo["tickets"] == [
        {
            "id": "T-SUMMARY",
            "owner": "BUILDER",
            "status": "todo",
            "priority": "P0",
            "goal_summary": "First non-empty line",
        }
    ]
    assert set(todo["tickets"][0]) == {"id", "owner", "status", "priority", "goal_summary"}


def test_load_project_board_limits_done_cards_to_archive_tail(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])
    _write_archive(host, [_ticket(f"T-DONE-{i:02d}", "done") for i in range(35)])

    board = load_project_board(host, "dev-os")

    assert board is not None
    done = next(column for column in board["columns"] if column["status"] == "done")
    assert done["done_truncated"] == 5
    assert len(done["tickets"]) == 30
    assert [ticket["id"] for ticket in done["tickets"]] == [
        f"T-DONE-{i:02d}" for i in range(5, 35)
    ]

    small_host = tmp_path / "small-dev-os"
    _write_queue(small_host, [])
    _write_archive(small_host, [_ticket(f"T-SMALL-{i:02d}", "done") for i in range(3)])
    small_board = load_project_board(small_host, "dev-os")
    assert small_board is not None
    small_done = next(column for column in small_board["columns"] if column["status"] == "done")
    assert small_done["done_truncated"] == 0
    assert [ticket["id"] for ticket in small_done["tickets"]] == [
        "T-SMALL-00",
        "T-SMALL-01",
        "T-SMALL-02",
    ]


def test_load_ticket_detail_finds_queue_archive_and_absent_tickets(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    active = _ticket("T-ACTIVE", "todo", context="active context")
    archived = _ticket("T-ARCHIVED", "done", context="archived context")
    _write_queue(host, [active])
    _write_archive(host, [archived])

    active_detail = load_ticket_detail(host, "dev-os", "T-ACTIVE")
    archived_detail = load_ticket_detail(host, "dev-os", "T-ARCHIVED")

    assert active_detail is not None
    assert active_detail["id"] == "T-ACTIVE"
    assert active_detail["goal"] == active["goal"]
    assert active_detail["dod"] == active["dod"]
    assert active_detail["context"] == "active context"

    assert archived_detail is not None
    assert archived_detail["id"] == "T-ARCHIVED"
    assert archived_detail["goal"] == archived["goal"]
    assert archived_detail["dod"] == archived["dod"]
    assert archived_detail["context"] == "archived context"

    assert load_ticket_detail(host, "dev-os", "T-ABSENT") is None


def test_blueprint_groups_by_wave_then_feature_with_done_counts(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket("T-X-W1-AUTH-01", "done"),
            _ticket("T-X-W1-AUTH-02", "todo"),
            _ticket("T-X-W1-INFRA-01", "done"),
            _ticket("T-X-W2-CHAT-01", "doing"),
        ],
    )

    bp = load_project_blueprint(host, "dev-os")

    assert bp is not None
    assert bp["ok"] is True
    assert bp["total"] == 4
    assert bp["done"] == 2
    assert [w["wave"] for w in bp["waves"]] == ["W1", "W2"]

    w1 = bp["waves"][0]
    assert w1["total"] == 3
    assert w1["done"] == 2
    assert [f["feature"] for f in w1["features"]] == ["AUTH", "INFRA"]
    auth = w1["features"][0]
    assert auth["total"] == 2
    assert auth["done"] == 1


def test_blueprint_no_wave_id_goes_to_cross_cutting_bucket_last(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket("T-X-W1-AUTH-01", "done"),
            _ticket("T-OS3-CONSUMER-SYNC-APPLY", "todo"),
        ],
    )

    bp = load_project_blueprint(host, "dev-os")

    assert bp is not None
    assert [w["wave"] for w in bp["waves"]] == ["W1", "cross-cutting"]
    cross = bp["waves"][-1]
    assert cross["features"][0]["feature"] == "CONSUMER"


def test_blueprint_short_id_absorbed_without_error(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [_ticket("T-X", "todo")])

    bp = load_project_blueprint(host, "dev-os")

    assert bp is not None
    assert bp["ok"] is True
    cross = bp["waves"][-1]
    assert cross["wave"] == "cross-cutting"
    assert cross["features"][0]["feature"] == "?"


def test_blueprint_wave_sort_is_numeric_with_cross_cutting_last(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket("T-X-W10-A-01", "todo"),
            _ticket("T-X-W2-A-01", "todo"),
            _ticket("T-X-MISC-01", "todo"),
        ],
    )

    bp = load_project_blueprint(host, "dev-os")

    assert bp is not None
    assert [w["wave"] for w in bp["waves"]] == ["W2", "W10", "cross-cutting"]


def test_blueprint_counts_only_done_status_and_invariants_hold(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(
        host,
        [
            _ticket("T-X-W1-A-01", "done"),
            _ticket("T-X-W1-A-02", "code_ready"),
            _ticket("T-X-W1-A-03", "blocked"),
        ],
    )

    bp = load_project_blueprint(host, "dev-os")

    assert bp is not None
    assert bp["done"] == 1
    assert bp["total"] == sum(w["total"] for w in bp["waves"])
    assert bp["done"] == sum(w["done"] for w in bp["waves"])
    for w in bp["waves"]:
        assert w["total"] == sum(f["total"] for f in w["features"])
        assert w["done"] == sum(f["done"] for f in w["features"])
        for f in w["features"]:
            assert len(f["tickets"]) == f["total"]
            assert sum(1 for t in f["tickets"] if t["done"]) == f["done"]
            assert set(f["tickets"][0]) == {"id", "owner", "status", "goal_summary", "done"}


def test_blueprint_empty_project_ok_with_no_waves(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])

    bp = load_project_blueprint(host, "dev-os")

    assert bp == {
        "name": "dev-os",
        "ok": True,
        "error": None,
        "total": 0,
        "done": 0,
        "waves": [],
    }


def test_blueprint_missing_queue_returns_not_ok_without_raising(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])
    (host / "projects" / "broken").mkdir(parents=True)
    register_project(host, "broken", "projects/broken")

    bp = load_project_blueprint(host, "broken")

    assert bp is not None
    assert bp["ok"] is False
    assert bp["error"]
    assert bp["total"] == 0
    assert bp["waves"] == []


def test_blueprint_unknown_project_returns_none(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    _write_queue(host, [])

    assert load_project_blueprint(host, "NOPE") is None


def test_load_project_plan_normalizes_prd_features_and_flows(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    basket = host / "projects" / "basket"
    register_project(host, "basket", "projects/basket")
    _write_plan(
        basket,
        {
            "project": "basket",
            "prd": {
                "overview": "Basket captures lightweight decisions.",
                "core_value": "Decide what to keep and what to let go.",
                "target_scenarios": [
                    {"persona": "PM", "scenario": "Review candidate ideas"},
                ],
                "success_metrics": {
                    "kpis": ["weekly decisions"],
                    "risks": ["stale captures"],
                    "open_issues": ["sharing model"],
                },
                "attributes": {
                    "category": "productivity",
                    "roles": ["owner", "viewer"],
                    "environments": ["web"],
                },
            },
            "features": [
                {
                    "id": "REQ-1",
                    "title": "Capture decisions",
                    "priority": "high",
                    "status": "in_progress",
                    "acceptance": "A requirement can hold feature children.",
                    "children": [
                        {
                            "id": "FEAT-1.1",
                            "title": "Inbox triage",
                            "priority": "med",
                            "status": "not_started",
                            "roles": ["owner"],
                            "children": [
                                {
                                    "id": "SPEC-1.1.1",
                                    "title": "Archive stale item",
                                    "priority": "low",
                                    "status": "complete",
                                    "ticket": "T-BASKET-W1-TRIAGE-01",
                                }
                            ],
                        }
                    ],
                }
            ],
            "flows": [
                {
                    "id": "FLOW-capture",
                    "name": "Capture",
                    "nodes": [
                        {"id": "start", "type": "start", "label": "Start"},
                        {"id": "inbox", "type": "page", "label": "Inbox"},
                        {"id": "keep", "type": "action", "label": "Keep"},
                    ],
                    "edges": [
                        {"from": "start", "to": "inbox", "label": "Open"},
                        {"from": "inbox", "to": "keep"},
                    ],
                }
            ],
        },
    )

    plan = load_project_plan(host, "basket")

    assert plan is not None
    assert plan["exists"] is True
    assert plan["project"] == "basket"
    assert plan["warnings"] == []
    assert set(plan["prd"]) == {
        "overview",
        "core_value",
        "target_scenarios",
        "success_metrics",
        "attributes",
    }
    root = plan["features"][0]
    child = root["children"][0]
    grandchild = child["children"][0]
    assert root["id"] == "REQ-1"
    assert root["title"] == "Capture decisions"
    assert root["priority"] == "high"
    assert root["status"] == "in_progress"
    assert set(root) >= {"id", "title", "priority", "status", "children"}
    assert set(child) >= {"id", "title", "priority", "status", "children"}
    assert set(grandchild) >= {"id", "title", "priority", "status", "children"}
    assert grandchild["ticket"] == "T-BASKET-W1-TRIAGE-01"
    assert plan["flows"] == [
        {
            "id": "FLOW-capture",
            "name": "Capture",
            "nodes": [
                {"id": "start", "type": "start", "label": "Start", "section": None},
                {"id": "inbox", "type": "page", "label": "Inbox", "section": None},
                {"id": "keep", "type": "action", "label": "Keep", "section": None},
            ],
            "edges": [
                {"from": "start", "to": "inbox", "label": "Open"},
                {"from": "inbox", "to": "keep", "label": ""},
            ],
        }
    ]


def test_load_project_plan_preserves_optional_flow_node_section(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    basket = host / "projects" / "basket"
    register_project(host, "basket", "projects/basket")
    _write_plan(
        basket,
        {
            "project": "basket",
            "flows": [
                {
                    "id": "FLOW-main",
                    "name": "Main Flow",
                    "nodes": [
                        {
                            "id": "save",
                            "type": "page",
                            "label": "Save",
                            "section": "저장",
                        },
                        {"id": "share", "type": "action", "label": "Share"},
                    ],
                    "edges": [{"from": "save", "to": "share", "label": "Next"}],
                }
            ],
        },
    )

    plan = load_project_plan(host, "basket")

    assert plan is not None
    assert plan["warnings"] == []
    assert plan["flows"][0]["nodes"] == [
        {"id": "save", "type": "page", "label": "Save", "section": "저장"},
        {"id": "share", "type": "action", "label": "Share", "section": None},
    ]


def test_load_project_plan_missing_file_for_registered_project_returns_exists_false(
    tmp_path: Path,
) -> None:
    host = tmp_path / "dev-os"
    register_project(host, "basket", "projects/basket")

    plan = load_project_plan(host, "basket")

    assert plan == {"exists": False, "project": "basket", "warnings": []}


def test_load_project_plan_falls_back_invalid_enums_and_warns(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    basket = host / "projects" / "basket"
    register_project(host, "basket", "projects/basket")
    _write_plan(
        basket,
        {
            "project": "basket",
            "features": [
                {
                    "id": "REQ-1",
                    "title": "Invalid enum holder",
                    "priority": "urgent",
                    "status": "paused",
                }
            ],
            "flows": [
                {
                    "id": "FLOW-invalid",
                    "name": "Invalid Flow",
                    "nodes": [
                        {"id": "start", "type": "launch", "label": "Start"},
                    ],
                    "edges": [],
                }
            ],
        },
    )

    plan = load_project_plan(host, "basket")

    assert plan is not None
    assert plan["features"][0]["priority"] == "med"
    assert plan["features"][0]["status"] == "not_started"
    assert plan["flows"][0]["nodes"][0]["type"] == "action"
    assert plan["warnings"] == [
        "feature REQ-1 priority 'urgent' is invalid; defaulted to 'med'",
        "feature REQ-1 status 'paused' is invalid; defaulted to 'not_started'",
        "flow FLOW-invalid node start type 'launch' is invalid; defaulted to 'action'",
    ]


def test_load_project_plan_skips_edges_with_unknown_node_ids(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"
    basket = host / "projects" / "basket"
    register_project(host, "basket", "projects/basket")
    _write_plan(
        basket,
        {
            "project": "basket",
            "flows": [
                {
                    "id": "FLOW-capture",
                    "name": "Capture",
                    "nodes": [
                        {"id": "start", "type": "start", "label": "Start"},
                        {"id": "done", "type": "page", "label": "Done"},
                    ],
                    "edges": [
                        {"from": "start", "to": "done", "label": "valid"},
                        {"from": "start", "to": "missing", "label": "invalid"},
                    ],
                }
            ],
        },
    )

    plan = load_project_plan(host, "basket")

    assert plan is not None
    assert plan["flows"][0]["edges"] == [
        {"from": "start", "to": "done", "label": "valid"}
    ]
    assert plan["warnings"] == [
        "flow FLOW-capture edge start -> missing references unknown node; skipped"
    ]


def test_load_project_plan_unknown_project_returns_none(tmp_path: Path) -> None:
    host = tmp_path / "dev-os"

    assert load_project_plan(host, "NOPE") is None
