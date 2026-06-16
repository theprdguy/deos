# Progress Blueprint Dashboard Section — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only "Progress Blueprint" view to the deos dashboard that renders each project's intended scope as a Wave → Feature → Ticket tree, auto-derived from ticket IDs, with a 2-state (done vs remaining) completion fill.

**Architecture:** Pure aggregation function in `server/dashboard_data.py` (`load_project_blueprint`) parses ticket IDs into a wave/feature tree from data the dashboard already loads (QUEUE + ARCHIVE). A new `GET /api/projects/{name}/blueprint` route in `server/dashboard.py` serves it. The single-page frontend gains a `Board | Blueprint` toggle and renders filled bars per wave/feature with click-to-expand drill-down reusing the existing ticket detail panel. No new ticket fields, no manual mapping, no build process changes.

**Tech Stack:** Python stdlib `http.server`, PyYAML (already present), vanilla JS / CSS (no build), pytest.

**Design reference:** `docs/superpowers/specs/2026-06-08-progress-blueprint-design.md`

---

## File Structure

- `server/dashboard_data.py` (modify) — add `load_project_blueprint()` + helpers `_parse_ticket_id()`, `_blueprint_card()`, `_wave_sort_key()`, and module constants. Reuses existing `_project_spec`, `_read_project_tickets`, `_goal_summary`, `_display_status`.
- `server/dashboard.py` (modify) — import `load_project_blueprint`, add route + `_serve_project_blueprint()` handler.
- `server/dashboard_static/index.html` (modify) — add `Board | Blueprint` toggle in topbar; add a `#blueprint` container alongside `#board`.
- `server/dashboard_static/app.js` (modify) — add view-mode state, blueprint fetch/render, expand/collapse, toggle handlers.
- `server/dashboard_static/style.css` (modify) — add toggle + wave/feature bar styles.
- `tests/test_dashboard_data.py` (modify) — unit tests for `load_project_blueprint`.
- `tests/test_dashboard_http.py` (modify) — HTTP tests for `/blueprint` route.

**Naming decisions (locked, use exactly these):**
- Cross-cutting (no-wave) bucket: data value `wave == "cross-cutting"` (ASCII, stable for tests). Frontend displays it as `기타 (cross-cutting)`.
- Unparseable feature segment: `feature == "?"`.
- Function: `load_project_blueprint`. Card key for completion: `done` (bool).

---

## Task 1: Blueprint data layer (`load_project_blueprint`)

**Files:**
- Modify: `server/dashboard_data.py`
- Test: `tests/test_dashboard_data.py`

- [ ] **Step 1: Write failing tests for ID parsing + tree shape**

Add to `tests/test_dashboard_data.py`. First update the import:

```python
from server.dashboard_data import (
    BOARD_STATUSES,
    list_dashboard_projects,
    load_project_blueprint,
    load_project_board,
    load_ticket_detail,
)
```

Then append these tests:

```python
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
    # feature order: total desc, then name asc -> AUTH(2) before INFRA(1)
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
            _ticket("T-X-MISC-01", "todo"),  # no-wave -> cross-cutting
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
    assert bp["done"] == 1  # only status==done counts
    # project total/done == sum of wave nodes == sum of feature nodes
    assert bp["total"] == sum(w["total"] for w in bp["waves"])
    assert bp["done"] == sum(w["done"] for w in bp["waves"])
    for w in bp["waves"]:
        assert w["total"] == sum(f["total"] for f in w["features"])
        assert w["done"] == sum(f["done"] for f in w["features"])
        for f in w["features"]:
            # tickets array length == feature total; done flag matches status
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest tests/test_dashboard_data.py -k blueprint -v`
Expected: FAIL with `ImportError: cannot import name 'load_project_blueprint'`.

- [ ] **Step 3: Implement the data layer**

In `server/dashboard_data.py`, add `import re` near the top (after `from pathlib import Path`):

```python
import re
```

Add module constants after `DEFAULT_DONE_LIMIT = 30`:

```python
CROSS_CUTTING = "cross-cutting"
UNKNOWN_FEATURE = "?"
_WAVE_RE = re.compile(r"^W(\d+)$")
```

Add these helpers (place them after `_goal_summary`):

```python
def _parse_ticket_id(ticket_id: object) -> tuple[str, str]:
    """Map a ticket id to (wave, feature).

    `T-<PROJ>-<Wxx>-<FEATURE>-<SEQ>` -> ("Wxx", "FEATURE").
    No wave segment -> ("cross-cutting", first segment after project).
    Too short to have a feature -> feature "?".
    """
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


def _blueprint_card(ticket: dict) -> dict:
    return {
        "id": ticket.get("id"),
        "owner": ticket.get("owner"),
        "status": _display_status(ticket),
        "goal_summary": _goal_summary(ticket),
        "done": ticket.get("status") == "done",
    }
```

Add the public function (place it after `load_project_board`):

```python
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
        for feature in sorted(features, key=lambda name: (-len(features[name]), name)):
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
            {"wave": wave, "total": wave_total, "done": wave_done, "features": feature_nodes}
        )

    return {
        "name": spec["name"],
        "ok": True,
        "error": None,
        "total": total,
        "done": done,
        "waves": waves,
    }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m pytest tests/test_dashboard_data.py -k blueprint -v`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add server/dashboard_data.py tests/test_dashboard_data.py
git commit -m "feat(dashboard): blueprint data layer — wave/feature tree from ticket ids"
```

---

## Task 2: Blueprint HTTP route

**Files:**
- Modify: `server/dashboard.py`
- Test: `tests/test_dashboard_http.py`

- [ ] **Step 1: Write failing HTTP tests**

Append to `tests/test_dashboard_http.py`:

```python
def test_get_project_blueprint_returns_tree_shape(host_root: Path) -> None:
    status, content_type, data = _get_json(host_root, "/api/projects/dev-os/blueprint")

    assert status == 200
    assert content_type.startswith("application/json")
    assert data["name"] == "dev-os"
    assert data["ok"] is True
    assert set(data) == {"name", "ok", "error", "total", "done", "waves"}
    assert isinstance(data["waves"], list)
    # host fixture ids (T-KNOWN, T-DOING, ...) have no wave segment -> cross-cutting
    assert data["waves"][-1]["wave"] == "cross-cutting"


def test_get_blueprint_unknown_project_returns_json_404(host_root: Path) -> None:
    status, content_type, data = _get_json(host_root, "/api/projects/NOPE/blueprint")

    assert status == 404
    assert content_type.startswith("application/json")
    assert data == {"error": "unknown project"}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest tests/test_dashboard_http.py -k blueprint -v`
Expected: FAIL — `/api/projects/dev-os/blueprint` currently hits the catch-all and returns 404 `{"error": "not found"}`, so `test_get_project_blueprint_returns_tree_shape` fails on status/shape.

- [ ] **Step 3: Add the route**

In `server/dashboard.py`, extend the import block:

```python
from server.dashboard_data import (
    list_dashboard_projects,
    load_project_blueprint,
    load_project_board,
    load_ticket_detail,
)
```

In `do_GET`, add this branch immediately after the existing 4-segment `tickets` branch (after the `_serve_project_board` block, before the 5-segment branch):

```python
        if len(segments) == 4 and segments[:2] == ["api", "projects"] and segments[3] == "blueprint":
            self._serve_project_blueprint(segments[2])
            return
```

Add the handler method (place it after `_serve_project_board`):

```python
    def _serve_project_blueprint(self, project_name: str) -> None:
        blueprint = load_project_blueprint(self.host_root, project_name)
        if blueprint is None:
            self._send_json(404, {"error": "unknown project"})
            return
        self._send_json(200, blueprint)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m pytest tests/test_dashboard_http.py -k blueprint -v`
Expected: PASS (2 tests).

- [ ] **Step 5: Run the full dashboard test suite (no regressions)**

Run: `python3 -m pytest tests/test_dashboard_data.py tests/test_dashboard_http.py -v`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add server/dashboard.py tests/test_dashboard_http.py
git commit -m "feat(dashboard): GET /api/projects/{name}/blueprint route"
```

---

## Task 3: Frontend — Board | Blueprint toggle + render

This task has no automated test (vanilla JS, no harness — consistent with the existing dashboard frontend). It ends with a manual verification procedure.

**Files:**
- Modify: `server/dashboard_static/index.html`
- Modify: `server/dashboard_static/app.js`
- Modify: `server/dashboard_static/style.css`

- [ ] **Step 1: Add the toggle + blueprint container to `index.html`**

In `#topbar-actions`, add a view toggle as the FIRST child (before the Refresh button):

```html
      <div id="view-toggle" class="view-toggle">
        <button id="view-board-btn" class="view-btn active" data-view="board">Board</button>
        <button id="view-blueprint-btn" class="view-btn" data-view="blueprint">Blueprint</button>
      </div>
```

In `#main-content`, add a blueprint container right after the `#board-area` div (sibling, before `#detail-panel`):

```html
    <!-- Progress blueprint (hidden until selected) -->
    <div id="blueprint-area" class="hidden">
      <div id="blueprint">
        <!-- Blueprint rendered by app.js -->
      </div>
    </div>
```

- [ ] **Step 2: Add view-mode state + DOM refs in `app.js`**

In the `state` object, add:

```javascript
  viewMode: 'board',     // 'board' | 'blueprint'
  blueprint: null,       // {name, ok, error, total, done, waves}
  expandedWaves: {},     // { [waveName]: true } expansion state
  expandedFeatures: {},  // { [waveName+'/'+feature]: true }
  blueprintLoading: false,
```

In the DOM refs `let` declaration line, add the new refs:

```javascript
let elBlueprint, elBlueprintArea, elBoardAreaWrap, elViewBoardBtn, elViewBlueprintBtn;
```

In `initRefs()`, add:

```javascript
  elBlueprint     = $('blueprint');
  elBlueprintArea = $('blueprint-area');
  elViewBoardBtn  = $('view-board-btn');
  elViewBlueprintBtn = $('view-blueprint-btn');
```

- [ ] **Step 3: Add view switching logic in `app.js`**

Add these functions (place them after `selectProject`):

```javascript
// ===== View mode =====
function setViewMode(mode) {
  state.viewMode = mode;
  elViewBoardBtn.classList.toggle('active', mode === 'board');
  elViewBlueprintBtn.classList.toggle('active', mode === 'blueprint');
  elBoardArea.classList.toggle('hidden', mode !== 'board');
  elBlueprintArea.classList.toggle('hidden', mode !== 'blueprint');
  if (mode === 'blueprint' && state.activeProject) {
    loadBlueprint(state.activeProject);
  } else if (mode === 'board' && state.activeProject) {
    loadBoard(state.activeProject);
  }
}

// ===== Blueprint =====
async function loadBlueprint(projectName) {
  state.blueprintLoading = true;
  renderBlueprintLoading();
  try {
    const data = await apiFetch(`/api/projects/${encodeURIComponent(projectName)}/blueprint`);
    state.blueprint = data;
    renderBlueprint();
  } catch (err) {
    renderBlueprintError(err.message);
  } finally {
    state.blueprintLoading = false;
  }
}
```

- [ ] **Step 4: Add blueprint render functions in `app.js`**

Add (place after the board render functions, before the detail panel section):

```javascript
// ===== Render: blueprint =====
function renderBlueprintLoading() {
  elBlueprint.innerHTML = '';
  const msg = document.createElement('div');
  msg.className = 'state-message';
  msg.innerHTML = '<div class="loading-spinner"></div><span>Loading blueprint...</span>';
  elBlueprint.appendChild(msg);
}

function renderBlueprintError(msg) {
  elBlueprint.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'error-box';
  box.textContent = 'Failed to load blueprint: ' + msg;
  elBlueprint.appendChild(box);
}

function waveLabel(wave) {
  return wave === 'cross-cutting' ? '기타 (cross-cutting)' : wave;
}

function pct(done, total) {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

function makeBar(done, total, className) {
  const bar = document.createElement('div');
  bar.className = className;
  const fill = document.createElement('div');
  fill.className = 'bp-fill';
  fill.style.width = pct(done, total) + '%';
  bar.appendChild(fill);
  return bar;
}

function renderBlueprint() {
  elBlueprint.innerHTML = '';
  const bp = state.blueprint;
  if (!bp) return;

  if (!bp.ok) {
    const box = document.createElement('div');
    box.className = 'error-box';
    box.textContent = bp.error || 'Unknown error loading blueprint';
    elBlueprint.appendChild(box);
    return;
  }

  // Project header with overall completion
  const header = document.createElement('div');
  header.className = 'bp-project-header';
  const name = document.createElement('span');
  name.className = 'bp-project-name';
  name.textContent = bp.name;
  const overall = document.createElement('span');
  overall.className = 'bp-project-pct';
  overall.textContent = `${bp.done}/${bp.total} (${pct(bp.done, bp.total)}%)`;
  header.appendChild(name);
  header.appendChild(overall);
  elBlueprint.appendChild(header);

  if ((bp.waves || []).length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-column';
    empty.textContent = 'No tickets';
    elBlueprint.appendChild(empty);
    return;
  }

  for (const wave of bp.waves) {
    elBlueprint.appendChild(renderWave(wave));
  }
}

function renderWave(wave) {
  const row = document.createElement('div');
  row.className = 'bp-wave';

  const head = document.createElement('div');
  head.className = 'bp-wave-head';
  const label = document.createElement('span');
  label.className = 'bp-wave-label';
  label.textContent = waveLabel(wave.wave);
  const count = document.createElement('span');
  count.className = 'bp-wave-count';
  count.textContent = `${wave.done}/${wave.total}`;
  head.appendChild(label);
  head.appendChild(count);
  row.appendChild(head);

  row.appendChild(makeBar(wave.done, wave.total, 'bp-track'));

  const featuresWrap = document.createElement('div');
  featuresWrap.className = 'bp-features';
  const expanded = !!state.expandedWaves[wave.wave];
  featuresWrap.classList.toggle('hidden', !expanded);
  for (const feature of wave.features) {
    featuresWrap.appendChild(renderFeature(wave.wave, feature));
  }
  row.appendChild(featuresWrap);

  head.addEventListener('click', () => {
    state.expandedWaves[wave.wave] = !state.expandedWaves[wave.wave];
    renderBlueprint();
  });

  return row;
}

function renderFeature(waveName, feature) {
  const wrap = document.createElement('div');
  wrap.className = 'bp-feature';

  const head = document.createElement('div');
  head.className = 'bp-feature-head';
  const label = document.createElement('span');
  label.className = 'bp-feature-label';
  label.textContent = feature.feature;
  const bar = makeBar(feature.done, feature.total, 'bp-fbar');
  const count = document.createElement('span');
  count.className = 'bp-feature-count';
  count.textContent = `${feature.done}/${feature.total}`;
  head.appendChild(label);
  head.appendChild(bar);
  head.appendChild(count);
  wrap.appendChild(head);

  const ticketsWrap = document.createElement('div');
  ticketsWrap.className = 'bp-tickets';
  const key = waveName + '/' + feature.feature;
  const expanded = !!state.expandedFeatures[key];
  ticketsWrap.classList.toggle('hidden', !expanded);
  for (const ticket of feature.tickets) {
    ticketsWrap.appendChild(renderBlueprintTicket(ticket));
  }
  wrap.appendChild(ticketsWrap);

  head.addEventListener('click', () => {
    state.expandedFeatures[key] = !state.expandedFeatures[key];
    renderBlueprint();
  });

  return wrap;
}

function renderBlueprintTicket(ticket) {
  const row = document.createElement('div');
  row.className = 'bp-ticket' + (ticket.done ? ' bp-ticket-done' : '');
  const mark = document.createElement('span');
  mark.className = 'bp-ticket-mark';
  mark.textContent = ticket.done ? '✓' : '·';
  const id = document.createElement('span');
  id.className = 'bp-ticket-id';
  id.textContent = ticket.id || '—';
  const goal = document.createElement('span');
  goal.className = 'bp-ticket-goal';
  goal.textContent = ticket.goal_summary || '';
  row.appendChild(mark);
  row.appendChild(id);
  row.appendChild(goal);
  row.addEventListener('click', () => loadDetail(state.activeProject, ticket.id));
  return row;
}
```

- [ ] **Step 5: Wire the toggle + reset blueprint state on project switch**

In `selectProject`, after `state.detail = null;` add a reset of blueprint expansion so switching projects starts clean:

```javascript
  state.blueprint = null;
  state.expandedWaves = {};
  state.expandedFeatures = {};
```

Then change the end of `selectProject` so it respects the current view mode. Replace:

```javascript
  renderTabs(); // update active state
  await loadBoard(name);
```

with:

```javascript
  renderTabs(); // update active state
  if (state.viewMode === 'blueprint') {
    await loadBlueprint(name);
  } else {
    await loadBoard(name);
  }
```

In `refresh()`, after `await loadProjects();` make the active view reload. Replace the body of `refresh()`:

```javascript
async function refresh() {
  resetAutoRefreshCountdown();
  await loadProjects();
  if (state.viewMode === 'blueprint' && state.activeProject) {
    await loadBlueprint(state.activeProject);
  }
  if (state.selectedCard) {
    await loadDetail(state.selectedCard.projectName, state.selectedCard.ticketId);
  }
}
```

Note: `loadProjects()` already calls `loadBoard` for the active project when in board mode; the added block covers blueprint mode.

In `init()`, register the toggle handlers (after the existing `addEventListener` calls):

```javascript
  elViewBoardBtn.addEventListener('click', () => setViewMode('board'));
  elViewBlueprintBtn.addEventListener('click', () => setViewMode('blueprint'));
```

- [ ] **Step 6: Add styles to `style.css`**

Append:

```css
/* ======= VIEW TOGGLE ======= */
.view-toggle {
  display: flex;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  overflow: hidden;
}
.view-btn {
  padding: 5px 12px;
  background: var(--color-surface);
  color: var(--color-text-muted);
  border: none;
  cursor: pointer;
  font-size: 12px;
}
.view-btn.active {
  background: var(--color-surface2);
  color: var(--color-text);
}

/* ======= BLUEPRINT ======= */
#blueprint-area {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}
#blueprint-area.hidden { display: none; }
#blueprint {
  max-width: 900px;
  margin: 0 auto;
}
.bp-project-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  border-bottom: 1px solid var(--color-border);
  padding-bottom: 8px;
  margin-bottom: 14px;
}
.bp-project-name { font-size: 20px; font-weight: 700; }
.bp-project-pct { font-size: 16px; color: var(--color-text-muted); }

.bp-wave { margin-bottom: 12px; }
.bp-wave-head {
  display: flex;
  justify-content: space-between;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 0;
}
.bp-wave-count { color: var(--color-text-muted); }
.bp-track {
  height: 16px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
  margin: 4px 0;
}
.bp-fill {
  height: 100%;
  background: var(--color-code_ready);
}

.bp-features { padding-left: 14px; margin-top: 4px; }
.bp-features.hidden { display: none; }
.bp-feature { margin: 4px 0; }
.bp-feature-head {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 12px;
}
.bp-feature-label { width: 140px; flex-shrink: 0; }
.bp-fbar {
  flex: 1;
  height: 9px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}
.bp-feature-count { color: var(--color-text-muted); width: 56px; text-align: right; }

.bp-tickets { padding-left: 154px; margin: 2px 0 6px; }
.bp-tickets.hidden { display: none; }
.bp-ticket {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 2px 0;
  font-size: 12px;
  cursor: pointer;
  color: var(--color-text-muted);
}
.bp-ticket:hover { color: var(--color-text); }
.bp-ticket-done .bp-ticket-mark { color: var(--color-code_ready); }
.bp-ticket-mark { width: 12px; flex-shrink: 0; }
.bp-ticket-id { font-family: ui-monospace, monospace; flex-shrink: 0; }
.bp-ticket-goal { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
```

- [ ] **Step 7: Manual verification**

Run: `python3 bin/deos dashboard --port 8799 --no-open`
Then open `http://127.0.0.1:8799/` in a browser and confirm:
1. Topbar shows a `Board | Blueprint` toggle; `Board` active by default; the existing kanban renders.
2. Click `Blueprint` → project header shows `done/total (NN%)`; wave rows render with filled bars; `cross-cutting` row (if any) appears last.
3. Click a wave row → feature bars expand/collapse.
4. Click a feature row → ticket list expands; done tickets show a `✓`.
5. Click a ticket → the existing detail panel opens with the full ticket.
6. Switch projects via tabs → blueprint reloads and expansion resets; toggle back to `Board` works.
7. A project whose `ok==false` shows its error string instead of bars.

Stop the server with Ctrl-C.

- [ ] **Step 8: Commit**

```bash
git add server/dashboard_static/index.html server/dashboard_static/app.js server/dashboard_static/style.css
git commit -m "feat(dashboard): Board|Blueprint toggle + progress blueprint view"
```

---

## Self-Review (completed during planning)

- **Spec coverage:** parsing rules (Task 1 `_parse_ticket_id`), wave sort + cross-cutting last (Task 1 + tests), 2-state done==status=="done" (Task 1 + test), per-feature `tickets` array no truncation (Task 1 invariant test), API contract incl. error shape (Task 2 + design), `404` unknown project (Task 2), frontend toggle/drill-down/detail-reuse/error display (Task 3 steps 1–7). All spec sections map to a task.
- **Placeholder scan:** none — every code step contains full code; every test step contains real assertions.
- **Type consistency:** `load_project_blueprint` return keys (`name, ok, error, total, done, waves`), wave node keys (`wave, total, done, features`), feature node keys (`feature, total, done, tickets`), card keys (`id, owner, status, goal_summary, done`), constant `CROSS_CUTTING == "cross-cutting"`, and frontend `state.viewMode`/refs are used identically across Tasks 1–3 and tests.
```
