"""Read-only ticket aggregation for the local dashboard."""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from server.projects_registry import list_projects
from server.ssot import find_ticket, read_queue_with_archive

BOARD_STATUSES = (
    "todo",
    "doing",
    "code_ready",
    "needs_pm",
    "blocked",
    "parked",
    "done",
)
UNKNOWN_STATUS = "unknown"
DEFAULT_DONE_LIMIT = 30
CROSS_CUTTING = "cross-cutting"
UNKNOWN_FEATURE = "?"
_WAVE_RE = re.compile(r"^W(\d+)$")
PLAN_PRIORITIES = {"low", "med", "high"}
PLAN_STATUSES = {"not_started", "in_progress", "complete", "suspended"}
PLAN_FLOW_NODE_TYPES = {"start", "section", "page", "action"}
DEFAULT_PLAN_PRIORITY = "med"
DEFAULT_PLAN_STATUS = "not_started"
DEFAULT_FLOW_NODE_TYPE = "action"


class _PlanFlowNode(dict):
    """Keep normalized section in Python while preserving old JSON for null sections."""

    def items(self):  # type: ignore[override]
        for key, value in super().items():
            if key == "section" and value is None:
                continue
            yield key, value


def _queue_path(root: Path) -> Path:
    return root / "devos" / "tasks" / "QUEUE.yaml"


def _plan_path(root: Path) -> Path:
    return root / "devos" / "plan.yaml"


def _resolve_root(host: Path, repo_path: object) -> Path:
    root = Path(str(repo_path or ""))
    if root.is_absolute():
        return root
    return host / root


def _project_specs(host: Path) -> list[dict]:
    host = Path(host)
    specs = [{"name": "dev-os", "repo_path": str(host), "root": host}]
    for record in list_projects(host):
        repo_path = record.get("repo_path", "")
        specs.append(
            {
                "name": record.get("name", "?"),
                "repo_path": str(repo_path),
                "root": _resolve_root(host, repo_path),
            }
        )
    return specs


def _project_spec(host: Path, name: str) -> dict | None:
    for spec in _project_specs(host):
        if spec["name"] == name:
            return spec
    return None


def _read_project_tickets(spec: dict) -> list[dict]:
    queue_path = _queue_path(spec["root"])
    if not queue_path.is_file():
        raise FileNotFoundError(f"QUEUE.yaml not found: {queue_path}")
    return list(read_queue_with_archive(queue_path).get("tickets", []))


def _read_project_plan(path: Path) -> dict:
    with path.open(encoding="utf-8") as handle:
        data = yaml.safe_load(handle) or {}
    if isinstance(data, dict):
        return data
    return {}


def _bucket_status(ticket: dict) -> str:
    status = ticket.get("status")
    if status in BOARD_STATUSES:
        return str(status)
    return UNKNOWN_STATUS


def _display_status(ticket: dict) -> str:
    status = ticket.get("status")
    if isinstance(status, str) and status.strip():
        return status
    return UNKNOWN_STATUS


def _empty_counts() -> dict:
    return {status: 0 for status in BOARD_STATUSES}


def _counts(tickets: list[dict]) -> dict:
    counts = _empty_counts()
    unknown = 0
    for ticket in tickets:
        bucket = _bucket_status(ticket)
        if bucket == UNKNOWN_STATUS:
            unknown += 1
        else:
            counts[bucket] += 1
    if unknown:
        counts[UNKNOWN_STATUS] = unknown
    return counts


def _goal_summary(ticket: dict) -> str:
    for line in str(ticket.get("goal") or "").splitlines():
        summary = line.strip()
        if summary:
            return summary
    return ""


def _parse_ticket_id(ticket_id: object) -> tuple[str, str]:
    """Map a ticket id to a blueprint wave and feature."""
    parts = str(ticket_id or "").split("-")
    if len(parts) >= 3 and _WAVE_RE.match(parts[2]):
        wave = parts[2]
        feature = parts[3] if len(parts) >= 4 else UNKNOWN_FEATURE
    else:
        wave = CROSS_CUTTING
        feature = parts[2] if len(parts) >= 3 else UNKNOWN_FEATURE
    return wave, feature


def _wave_sort_key(wave: str) -> tuple[int, int]:
    if wave == CROSS_CUTTING:
        return (1, 0)
    match = _WAVE_RE.match(wave)
    return (0, int(match.group(1)) if match else 0)


def _card(ticket: dict) -> dict:
    return {
        "id": ticket.get("id"),
        "owner": ticket.get("owner"),
        "status": _display_status(ticket),
        "priority": ticket.get("priority"),
        "goal_summary": _goal_summary(ticket),
    }


def _blueprint_card(ticket: dict) -> dict:
    return {
        "id": ticket.get("id"),
        "owner": ticket.get("owner"),
        "status": _display_status(ticket),
        "goal_summary": _goal_summary(ticket),
        "done": ticket.get("status") == "done",
    }


def _string(value: object) -> str:
    if value is None:
        return ""
    return str(value)


def _list(value: object) -> list:
    return value if isinstance(value, list) else []


def _normalize_prd(raw: object) -> dict:
    source = raw if isinstance(raw, dict) else {}
    success_metrics = source.get("success_metrics")
    if not isinstance(success_metrics, dict):
        success_metrics = {}
    attributes = source.get("attributes")
    if not isinstance(attributes, dict):
        attributes = {}
    return {
        "overview": _string(source.get("overview")),
        "core_value": _string(source.get("core_value")),
        "target_scenarios": _list(source.get("target_scenarios")),
        "success_metrics": {
            "kpis": _list(success_metrics.get("kpis")),
            "risks": _list(success_metrics.get("risks")),
            "open_issues": _list(success_metrics.get("open_issues")),
        },
        "attributes": {
            "category": _string(attributes.get("category")),
            "roles": _list(attributes.get("roles")),
            "environments": _list(attributes.get("environments")),
        },
    }


def _normalize_feature_node(raw: object, warnings: list[str]) -> dict:
    source = raw if isinstance(raw, dict) else {}
    node_id = _string(source.get("id"))
    priority = _string(source.get("priority")) or DEFAULT_PLAN_PRIORITY
    if priority not in PLAN_PRIORITIES:
        warnings.append(
            f"feature {node_id} priority {priority!r} is invalid; "
            f"defaulted to {DEFAULT_PLAN_PRIORITY!r}"
        )
        priority = DEFAULT_PLAN_PRIORITY

    status = _string(source.get("status")) or DEFAULT_PLAN_STATUS
    if status not in PLAN_STATUSES:
        warnings.append(
            f"feature {node_id} status {status!r} is invalid; "
            f"defaulted to {DEFAULT_PLAN_STATUS!r}"
        )
        status = DEFAULT_PLAN_STATUS

    node = {
        "id": node_id,
        "title": _string(source.get("title")),
        "priority": priority,
        "status": status,
        "children": [
            _normalize_feature_node(child, warnings)
            for child in _list(source.get("children"))
        ],
    }
    for optional_key in ("description", "acceptance", "roles", "ticket"):
        if optional_key in source:
            node[optional_key] = source[optional_key]
    return node


def _normalize_features(raw: object, warnings: list[str]) -> list[dict]:
    return [_normalize_feature_node(item, warnings) for item in _list(raw)]


def _normalize_flow_node(raw: object, flow_id: str, warnings: list[str]) -> dict:
    source = raw if isinstance(raw, dict) else {}
    node_id = _string(source.get("id"))
    node_type = _string(source.get("type")) or DEFAULT_FLOW_NODE_TYPE
    raw_section = source.get("section")
    if node_type not in PLAN_FLOW_NODE_TYPES:
        warnings.append(
            f"flow {flow_id} node {node_id} type {node_type!r} is invalid; "
            f"defaulted to {DEFAULT_FLOW_NODE_TYPE!r}"
        )
        node_type = DEFAULT_FLOW_NODE_TYPE
    return _PlanFlowNode(
        {
            "id": node_id,
            "type": node_type,
            "label": _string(source.get("label")),
            "section": _string(raw_section) if raw_section is not None else None,
        }
    )


def _normalize_flow_edge(raw: object) -> dict:
    source = raw if isinstance(raw, dict) else {}
    return {
        "from": _string(source.get("from")),
        "to": _string(source.get("to")),
        "label": _string(source.get("label")),
    }


def _normalize_flow(raw: object, warnings: list[str]) -> dict:
    source = raw if isinstance(raw, dict) else {}
    flow_id = _string(source.get("id"))
    nodes = [
        _normalize_flow_node(node, flow_id, warnings)
        for node in _list(source.get("nodes"))
    ]
    node_ids = {node["id"] for node in nodes}

    edges = []
    for raw_edge in _list(source.get("edges")):
        edge = _normalize_flow_edge(raw_edge)
        if edge["from"] not in node_ids or edge["to"] not in node_ids:
            warnings.append(
                f"flow {flow_id} edge {edge['from']} -> {edge['to']} "
                "references unknown node; skipped"
            )
            continue
        edges.append(edge)

    return {
        "id": flow_id,
        "name": _string(source.get("name")),
        "nodes": nodes,
        "edges": edges,
    }


def _normalize_flows(raw: object, warnings: list[str]) -> list[dict]:
    return [_normalize_flow(item, warnings) for item in _list(raw)]


def _normalize_project_plan(project: str, data: dict) -> dict:
    warnings: list[str] = []
    return {
        "exists": True,
        "project": project,
        "prd": _normalize_prd(data.get("prd")),
        "features": _normalize_features(data.get("features"), warnings),
        "flows": _normalize_flows(data.get("flows"), warnings),
        "warnings": warnings,
    }


def _error_summary(spec: dict, exc: Exception) -> dict:
    return {
        "name": spec["name"],
        "repo_path": spec["repo_path"],
        "ok": False,
        "error": str(exc) or exc.__class__.__name__,
        "counts": _empty_counts(),
        "total": 0,
    }


def list_dashboard_projects(host: Path) -> list[dict]:
    """Return project summaries for the host followed by registry projects."""
    rows: list[dict] = []
    for spec in _project_specs(Path(host)):
        try:
            tickets = _read_project_tickets(spec)
        except Exception as exc:
            rows.append(_error_summary(spec, exc))
            continue
        rows.append(
            {
                "name": spec["name"],
                "repo_path": spec["repo_path"],
                "ok": True,
                "error": None,
                "counts": _counts(tickets),
                "total": len(tickets),
            }
        )
    return rows


def load_project_board(host: Path, name: str, *, done_limit: int = DEFAULT_DONE_LIMIT) -> dict | None:
    """Return status-grouped dashboard cards for one project."""
    spec = _project_spec(Path(host), name)
    if spec is None:
        return None

    try:
        tickets = _read_project_tickets(spec)
    except Exception as exc:
        return {
            "name": spec["name"],
            "ok": False,
            "error": str(exc) or exc.__class__.__name__,
            "columns": [],
        }

    grouped = {status: [] for status in BOARD_STATUSES}
    unknown: list[dict] = []
    for ticket in tickets:
        card = _card(ticket)
        bucket = _bucket_status(ticket)
        if bucket == UNKNOWN_STATUS:
            unknown.append(card)
        else:
            grouped[bucket].append(card)

    columns: list[dict] = []
    limit = max(done_limit, 0)
    for status in BOARD_STATUSES:
        cards = grouped[status]
        column = {"status": status, "tickets": cards}
        if status == "done":
            omitted = max(len(cards) - limit, 0)
            column["done_truncated"] = omitted
            if omitted:
                column["tickets"] = cards[-limit:] if limit else []
        columns.append(column)
    if unknown:
        columns.append({"status": UNKNOWN_STATUS, "tickets": unknown})

    return {"name": spec["name"], "ok": True, "error": None, "columns": columns}


def load_project_blueprint(host: Path, name: str) -> dict | None:
    """Return a wave -> feature -> ticket tree with done counts for one project."""
    spec = _project_spec(Path(host), name)
    if spec is None:
        return None

    try:
        tickets = _read_project_tickets(spec)
    except Exception as exc:
        return {
            "name": spec["name"],
            "ok": False,
            "error": str(exc) or exc.__class__.__name__,
            "total": 0,
            "done": 0,
            "waves": [],
        }

    grouped: dict[str, dict[str, list[dict]]] = {}
    total = 0
    done = 0
    for ticket in tickets:
        wave, feature = _parse_ticket_id(ticket.get("id"))
        card = _blueprint_card(ticket)
        grouped.setdefault(wave, {}).setdefault(feature, []).append(card)
        total += 1
        if card["done"]:
            done += 1

    waves: list[dict] = []
    for wave in sorted(grouped, key=_wave_sort_key):
        features = grouped[wave]
        feature_nodes: list[dict] = []
        wave_total = 0
        wave_done = 0
        for feature in sorted(features, key=lambda item: (-len(features[item]), item)):
            cards = sorted(features[feature], key=lambda card: str(card["id"]))
            feature_done = sum(1 for card in cards if card["done"])
            feature_nodes.append(
                {
                    "feature": feature,
                    "total": len(cards),
                    "done": feature_done,
                    "tickets": cards,
                }
            )
            wave_total += len(cards)
            wave_done += feature_done
        waves.append(
            {
                "wave": wave,
                "total": wave_total,
                "done": wave_done,
                "features": feature_nodes,
            }
        )

    return {
        "name": spec["name"],
        "ok": True,
        "error": None,
        "total": total,
        "done": done,
        "waves": waves,
    }


def load_project_plan(host: Path, name: str) -> dict | None:
    """Return normalized PRD/features/flows from a project's plan.yaml."""
    spec = _project_spec(Path(host), name)
    if spec is None:
        return None

    path = _plan_path(spec["root"])
    if not path.is_file():
        return {"exists": False, "project": spec["name"], "warnings": []}

    return _normalize_project_plan(spec["name"], _read_project_plan(path))


def load_ticket_detail(host: Path, name: str, ticket_id: str) -> dict | None:
    """Return a full ticket dict from QUEUE or ARCHIVE, or None when absent."""
    spec = _project_spec(Path(host), name)
    if spec is None:
        return None
    queue_path = _queue_path(spec["root"])
    if not queue_path.is_file():
        return None
    ticket, _source = find_ticket(queue_path, ticket_id)
    return ticket
