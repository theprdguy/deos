/* deos Dashboard — app.js */
'use strict';

// ===== State =====
const state = {
  projects: [],           // [{name, repo_path, ok, error, counts, total}]
  activeProject: null,    // project name string
  board: null,            // {name, ok, error, columns}
  viewMode: 'board',      // 'board' | 'blueprint' | 'plan'
  blueprint: null,        // {name, ok, error, total, done, waves}
  expandedWaves: {},      // { [waveName]: true }
  expandedFeatures: {},   // { [waveName+'/'+feature]: true }
  plan: null,             // {exists, project, prd, features, flows, warnings}
  planSubTab: 'prd',     // 'prd' | 'features' | 'flow'
  featSubTab: 'tree',    // 'tree' | 'directory'
  selectedDirNode: null,  // feature node selected in Directory panel
  activeFlowId: null,    // currently selected flow id in User Flow tab
  cyInstance: null,      // Cytoscape instance (destroyed on re-render)
  cyFlowFingerprint: null, // fingerprint of last rendered flow (DOD 11)
  planLoading: false,
  selectedCard: null,     // {projectName, ticketId}
  detail: null,           // full ticket object or null
  autoRefresh: false,
  autoRefreshTimer: null,
  autoRefreshInterval: 10, // seconds
  autoRefreshCountdown: 0,
  loading: false,
  boardLoading: false,
  blueprintLoading: false,
  detailLoading: false,
};

// ===== DOM refs =====
const $ = id => document.getElementById(id);
let elProjectTabs, elBoard, elBoardArea, elDetailPanel, elDetailBody, elDetailTitle;
let elBlueprint, elBlueprintArea, elViewBoardBtn, elViewBlueprintBtn, elViewPlanBtn;
let elPlanArea, elPlanWarnings;
let elPlanTabPrd, elPlanTabFeatures, elPlanTabFlow;
let elPlanPrd, elPlanFeatures, elPlanFlow;
let elFeatTabTree, elFeatTabDir;
let elFeatTree, elFeatDir, elDirList, elDirDetailBody;
let elFlowSelectorBar, elFlowSelect, elFlowCanvas, elFlowLegend, elFlowNodePopover, elFlowEmpty;
let elFeaturesSegmentBar;
let elRefreshBtn, elAutoRefreshBtn, elCountdown;

function initRefs() {
  elProjectTabs      = $('project-tabs');
  elBoard            = $('board');
  elBoardArea        = $('board-area');
  elBlueprint        = $('blueprint');
  elBlueprintArea    = $('blueprint-area');
  elPlanArea         = $('plan-area');
  elPlanWarnings     = $('plan-warnings');
  elPlanTabPrd       = $('plan-tab-prd');
  elPlanTabFeatures  = $('plan-tab-features');
  elPlanTabFlow      = $('plan-tab-flow');
  elPlanPrd          = $('plan-prd');
  elPlanFeatures     = $('plan-features');
  elPlanFlow         = $('plan-flow');
  elFeatTabTree      = $('feat-tab-tree');
  elFeatTabDir       = $('feat-tab-dir');
  elFeatTree         = $('feat-tree');
  elFeatDir          = $('feat-dir');
  elDirList          = $('dir-list');
  elDirDetailBody    = $('dir-detail-body');
  elDetailPanel      = $('detail-panel');
  elDetailBody       = $('detail-body');
  elDetailTitle      = $('detail-title');
  elViewBoardBtn     = $('view-board-btn');
  elViewBlueprintBtn = $('view-blueprint-btn');
  elViewPlanBtn      = $('view-plan-btn');
  elFlowSelectorBar  = $('flow-selector-bar');
  elFlowSelect       = $('flow-select');
  elFlowCanvas       = $('flow-canvas');
  elFlowLegend       = $('flow-legend');
  elFlowNodePopover  = $('flow-node-popover');
  elFlowEmpty        = $('flow-empty');
  elFlowSwimlaneOverlay = $('flow-swimlane-overlay');
  elFeaturesSegmentBar = $('features-segment-bar');
  elRefreshBtn       = $('refresh-btn');
  elAutoRefreshBtn   = $('auto-refresh-btn');
  elCountdown        = $('auto-refresh-countdown');
}

// ===== API helpers =====
async function apiFetch(url) {
  const res = await fetch(url, { method: 'GET', cache: 'no-store' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// ===== Project list =====
async function loadProjects() {
  try {
    const data = await apiFetch('/api/projects');
    state.projects = data.projects || [];
    renderTabs();
    if (state.projects.length > 0 && !state.activeProject) {
      await selectProject(state.projects[0].name);
    } else if (state.activeProject) {
      if (state.viewMode === 'blueprint') {
        await loadBlueprint(state.activeProject);
      } else if (state.viewMode === 'plan') {
        await loadPlan(state.activeProject);
      } else {
        await loadBoard(state.activeProject);
      }
    }
  } catch (err) {
    renderTabsError(err.message);
  }
}

// ===== Board =====
async function loadBoard(projectName) {
  state.boardLoading = true;
  renderBoardLoading();
  try {
    const data = await apiFetch(`/api/projects/${encodeURIComponent(projectName)}/tickets`);
    state.board = data;
    renderBoard();
  } catch (err) {
    renderBoardError(err.message);
  } finally {
    state.boardLoading = false;
  }
}

// ===== Ticket detail =====
async function loadDetail(projectName, ticketId) {
  state.detailLoading = true;
  state.selectedCard = { projectName, ticketId };
  showDetailLoading(ticketId);
  try {
    const data = await apiFetch(`/api/projects/${encodeURIComponent(projectName)}/tickets/${encodeURIComponent(ticketId)}`);
    state.detail = data;
    renderDetail(data);
  } catch (err) {
    renderDetailError(ticketId, err.message);
  } finally {
    state.detailLoading = false;
  }
}

// ===== Tab selection =====
async function selectProject(name) {
  state.activeProject = name;
  state.selectedCard = null;
  state.detail = null;
  state.blueprint = null;
  state.plan = null;
  state.activeFlowId = null;
  state.expandedWaves = {};
  state.expandedFeatures = {};
  state.selectedDirNode = null;
  destroyCy();
  hideDetail();
  renderTabs(); // update active state
  if (state.viewMode === 'blueprint') {
    await loadBlueprint(name);
  } else if (state.viewMode === 'plan') {
    await loadPlan(name);
  } else {
    await loadBoard(name);
  }
}

// ===== View mode =====
function setViewMode(mode) {
  // DOD 9: destroy Cytoscape when leaving plan mode
  if (state.viewMode === 'plan' && mode !== 'plan') {
    destroyCy();
  }
  state.viewMode = mode;
  elViewBoardBtn.classList.toggle('active', mode === 'board');
  elViewBlueprintBtn.classList.toggle('active', mode === 'blueprint');
  elViewPlanBtn.classList.toggle('active', mode === 'plan');
  elBoardArea.classList.toggle('hidden', mode !== 'board');
  elBlueprintArea.classList.toggle('hidden', mode !== 'blueprint');
  elPlanArea.classList.toggle('hidden', mode !== 'plan');
  if (mode === 'blueprint' && state.activeProject) {
    loadBlueprint(state.activeProject);
  } else if (mode === 'plan' && state.activeProject) {
    loadPlan(state.activeProject);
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

// ===== Plan =====
async function loadPlan(projectName) {
  state.planLoading = true;
  renderPlanLoading();
  try {
    const data = await apiFetch(`/api/projects/${encodeURIComponent(projectName)}/plan`);
    state.plan = data;
    renderPlan();
  } catch (err) {
    renderPlanError(err.message);
  } finally {
    state.planLoading = false;
  }
}

// ===== Refresh =====
async function refresh() {
  resetAutoRefreshCountdown();
  await loadProjects();
  if (state.selectedCard) {
    await loadDetail(state.selectedCard.projectName, state.selectedCard.ticketId);
  }
}

// ===== Auto-refresh =====
function startAutoRefresh() {
  stopAutoRefresh();
  state.autoRefresh = true;
  state.autoRefreshCountdown = state.autoRefreshInterval;
  renderAutoRefreshBtn();
  state.autoRefreshTimer = setInterval(autoRefreshTick, 1000);
}

function stopAutoRefresh() {
  state.autoRefresh = false;
  if (state.autoRefreshTimer) {
    clearInterval(state.autoRefreshTimer);
    state.autoRefreshTimer = null;
  }
  state.autoRefreshCountdown = 0;
  renderAutoRefreshBtn();
}

function resetAutoRefreshCountdown() {
  state.autoRefreshCountdown = state.autoRefreshInterval;
  renderAutoRefreshBtn();
}

function autoRefreshTick() {
  state.autoRefreshCountdown -= 1;
  if (state.autoRefreshCountdown <= 0) {
    state.autoRefreshCountdown = state.autoRefreshInterval;
    refresh();
    return;
  }
  renderAutoRefreshBtn();
}

function toggleAutoRefresh() {
  if (state.autoRefresh) {
    stopAutoRefresh();
  } else {
    startAutoRefresh();
  }
}

// ===== Render: project tabs =====
function renderTabs() {
  elProjectTabs.innerHTML = '';
  for (const project of state.projects) {
    const tab = document.createElement('button');
    tab.className = 'project-tab' + (project.name === state.activeProject ? ' active' : '');
    tab.dataset.name = project.name;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'tab-name';
    nameSpan.textContent = project.name;

    const countSpan = document.createElement('span');
    countSpan.className = 'tab-count';
    countSpan.textContent = project.total;

    tab.appendChild(nameSpan);
    tab.appendChild(countSpan);

    if (!project.ok) {
      const dot = document.createElement('span');
      dot.className = 'error-dot';
      dot.title = project.error || 'Error loading project';
      tab.appendChild(dot);
    }

    tab.addEventListener('click', () => selectProject(project.name));
    elProjectTabs.appendChild(tab);
  }
}

function renderTabsError(msg) {
  elProjectTabs.innerHTML = '';
  const span = document.createElement('span');
  span.style.color = 'var(--color-danger)';
  span.style.fontSize = '12px';
  span.textContent = 'Failed to load projects: ' + msg;
  elProjectTabs.appendChild(span);
}

// ===== Render: board =====
function renderBoardLoading() {
  elBoard.innerHTML = '';
  const msg = document.createElement('div');
  msg.className = 'state-message';
  msg.innerHTML = '<div class="loading-spinner"></div><span>Loading board...</span>';
  elBoard.appendChild(msg);
}

function renderBoardError(msg) {
  elBoard.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'error-box';
  box.textContent = 'Failed to load board: ' + msg;
  elBoard.appendChild(box);
}

const CANONICAL_STATUS_LABELS = {
  todo:       'To Do',
  doing:      'In Progress',
  code_ready: 'Code Ready',
  needs_pm:   'Needs PM',
  blocked:    'Blocked',
  parked:     'Parked',
  done:       'Done',
  unknown:    'Unknown',
};

function renderBoard() {
  elBoard.innerHTML = '';

  if (!state.board) return;

  if (!state.board.ok) {
    const box = document.createElement('div');
    box.className = 'error-box';
    box.textContent = state.board.error || 'Unknown error loading project data';
    elBoard.appendChild(box);
    return;
  }

  const columns = state.board.columns || [];
  for (const col of columns) {
    elBoard.appendChild(renderColumn(col));
  }
}

function renderColumn(col) {
  const el = document.createElement('div');
  el.className = 'column';

  const header = document.createElement('div');
  header.className = 'column-header';

  const dot = document.createElement('span');
  dot.className = 'column-status-dot';
  dot.dataset.status = col.status;

  const title = document.createElement('h3');
  title.textContent = CANONICAL_STATUS_LABELS[col.status] || col.status;

  const count = document.createElement('span');
  count.className = 'column-count';
  count.textContent = (col.tickets || []).length;

  header.appendChild(dot);
  header.appendChild(title);
  header.appendChild(count);
  el.appendChild(header);

  const cards = document.createElement('div');
  cards.className = 'column-cards';

  const tickets = col.tickets || [];
  if (tickets.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-column';
    empty.textContent = 'No tickets';
    cards.appendChild(empty);
  } else {
    for (const ticket of tickets) {
      cards.appendChild(renderCard(ticket));
    }
  }
  el.appendChild(cards);

  // done_truncated affordance
  if (col.status === 'done' && col.done_truncated && col.done_truncated > 0) {
    const more = document.createElement('div');
    more.className = 'column-more';
    more.textContent = '+' + col.done_truncated + ' more done';
    el.appendChild(more);
  }

  return el;
}

function renderCard(ticket) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.status = ticket.status || 'unknown';
  card.dataset.id = ticket.id || '';

  // Check if this card is currently selected
  if (
    state.selectedCard &&
    state.selectedCard.ticketId === ticket.id &&
    state.selectedCard.projectName === state.activeProject
  ) {
    card.classList.add('selected');
  }

  const idEl = document.createElement('div');
  idEl.className = 'card-id';
  idEl.textContent = ticket.id || '—';
  card.appendChild(idEl);

  const goalEl = document.createElement('div');
  goalEl.className = 'card-goal';
  goalEl.textContent = ticket.goal_summary || '(no description)';
  card.appendChild(goalEl);

  const footer = document.createElement('div');
  footer.className = 'card-footer';

  const badge = document.createElement('span');
  const owner = ticket.owner || '';
  badge.className = 'owner-badge owner-' + owner.toLowerCase().replace(/[^a-z0-9]/g, '');
  badge.textContent = owner || '?';
  badge.title = owner;
  footer.appendChild(badge);

  if (ticket.priority) {
    const prio = document.createElement('span');
    const p = String(ticket.priority).toLowerCase();
    prio.className = 'priority-indicator priority-' + (p === 'high' || p === 'medium' || p === 'low' ? p : 'unknown');
    prio.title = 'Priority: ' + ticket.priority;
    footer.appendChild(prio);
  }

  card.appendChild(footer);

  card.addEventListener('click', () => {
    // Deselect all cards
    document.querySelectorAll('.card.selected').forEach(c => c.classList.remove('selected'));
    card.classList.add('selected');
    loadDetail(state.activeProject, ticket.id);
  });

  return card;
}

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

// ===== Render: plan =====

function renderPlanLoading() {
  // P2-b: clear stale selectedDirNode on loading state
  state.selectedDirNode = null;
  elPlanPrd.innerHTML = '<div class="state-message"><div class="loading-spinner"></div><span>Loading plan...</span></div>';
  elFeatTree.innerHTML = '';
  elDirList.innerHTML = '';
  elDirDetailBody.innerHTML = '<div class="plan-empty-hint">목록에서 항목을 선택하면 상세 내용이 표시됩니다.</div>';
  elPlanWarnings.classList.add('hidden');
}

function renderPlanError(msg) {
  elPlanPrd.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'error-box';
  box.textContent = 'Failed to load plan: ' + msg;
  elPlanPrd.appendChild(box);
  elPlanWarnings.classList.add('hidden');
}

function renderPlan() {
  const plan = state.plan;
  if (!plan) return;

  // warnings banner (DOD 6 — icon + lead-in, normal body font)
  const warnings = plan.warnings || [];
  if (warnings.length > 0) {
    elPlanWarnings.classList.remove('hidden');
    elPlanWarnings.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'plan-warn-title';
    title.innerHTML = '<span class="plan-warn-icon" aria-hidden="true">&#9888;</span> 기획 데이터에 일부 문제가 있습니다:';
    elPlanWarnings.appendChild(title);
    warnings.forEach(w => {
      const item = document.createElement('div');
      item.className = 'plan-warn-item';
      item.textContent = w;
      elPlanWarnings.appendChild(item);
    });
  } else {
    elPlanWarnings.classList.add('hidden');
  }

  // exists==false: empty state (DOD 5 — no internal filename exposed)
  if (!plan.exists) {
    // P2-b: clear stale selectedDirNode when plan does not exist
    state.selectedDirNode = null;
    const msg = document.createElement('div');
    msg.className = 'plan-empty-hint plan-not-found';
    msg.textContent = '아직 기획이 시작되지 않았습니다.';
    elPlanPrd.innerHTML = '';
    elPlanPrd.appendChild(msg);
    elFeatTree.innerHTML = '';
    elDirList.innerHTML = '';
    elDirDetailBody.innerHTML = '<div class="plan-empty-hint">목록에서 항목을 선택하면 상세 내용이 표시됩니다.</div>';
    return;
  }

  renderPrd(plan.prd || {});
  renderFeatures(plan.features || []);
  // If flow tab is currently active, render flow too
  if (state.planSubTab === 'flow') {
    renderFlow();
  }
}

// --- PRD tab ---

// Lightweight markdown-to-html: bold, lists, newlines
function mdToHtml(text) {
  if (!text) return '';
  let html = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  // bold: **text**
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // unordered list items starting with -
  const lines = html.split('\n');
  const out = [];
  let inList = false;
  for (const line of lines) {
    const m = line.match(/^(\s*)-\s+(.*)/);
    if (m) {
      if (!inList) { out.push('<ul class="plan-md-list">'); inList = true; }
      out.push(`<li>${m[2]}</li>`);
    } else {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(line ? `<p>${line}</p>` : '');
    }
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

function prdCard(label, contentHtml) {
  const card = document.createElement('div');
  card.className = 'prd-card';
  const lbl = document.createElement('div');
  lbl.className = 'prd-card-label';
  lbl.textContent = label;
  const body = document.createElement('div');
  body.className = 'prd-card-body';
  body.innerHTML = contentHtml || '<span class="plan-text-muted">(미작성)</span>';
  card.appendChild(lbl);
  card.appendChild(body);
  return card;
}

function renderPrd(prd) {
  elPlanPrd.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'prd-grid';

  // overview
  wrap.appendChild(prdCard('Overview', mdToHtml(prd.overview)));

  // core_value
  wrap.appendChild(prdCard('Core Value', mdToHtml(prd.core_value)));

  // target_scenarios
  const scenarios = prd.target_scenarios || [];
  let scenarioHtml = '';
  if (scenarios.length === 0) {
    scenarioHtml = '<span class="plan-text-muted">(미작성)</span>';
  } else {
    scenarioHtml = scenarios.map(s => {
      const persona = String(s.persona || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const scenario = String(s.scenario || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<div class="prd-scenario"><span class="prd-persona">${persona}</span><span class="prd-scenario-text">${scenario}</span></div>`;
    }).join('');
  }
  wrap.appendChild(prdCard('Target Scenarios', scenarioHtml));

  // success_metrics
  const sm = prd.success_metrics || {};
  let metricsHtml = '';
  if ((sm.kpis || []).length > 0) {
    metricsHtml += '<div class="prd-metric-group"><span class="prd-metric-label">KPIs</span><ul class="plan-md-list">' +
      (sm.kpis || []).map(k => `<li>${String(k).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</li>`).join('') + '</ul></div>';
  }
  if ((sm.risks || []).length > 0) {
    metricsHtml += '<div class="prd-metric-group"><span class="prd-metric-label">Risks</span><ul class="plan-md-list">' +
      (sm.risks || []).map(r => `<li>${String(r).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</li>`).join('') + '</ul></div>';
  }
  if ((sm.open_issues || []).length > 0) {
    metricsHtml += '<div class="prd-metric-group"><span class="prd-metric-label">Open Issues</span><ul class="plan-md-list">' +
      (sm.open_issues || []).map(i => `<li>${String(i).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</li>`).join('') + '</ul></div>';
  }
  wrap.appendChild(prdCard('Success Metrics', metricsHtml || '<span class="plan-text-muted">(미작성)</span>'));

  // attributes
  const attr = prd.attributes || {};
  let attrHtml = '';
  if (attr.category) attrHtml += `<div class="prd-attr-row"><span class="prd-attr-key">Category</span><span class="prd-attr-val">${String(attr.category).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span></div>`;
  if ((attr.roles || []).length > 0) attrHtml += `<div class="prd-attr-row"><span class="prd-attr-key">Roles</span><span class="prd-attr-val">${(attr.roles || []).map(r => String(r).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join(', ')}</span></div>`;
  if ((attr.environments || []).length > 0) attrHtml += `<div class="prd-attr-row"><span class="prd-attr-key">Environments</span><span class="prd-attr-val">${(attr.environments || []).map(e => String(e).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join(', ')}</span></div>`;
  wrap.appendChild(prdCard('Attributes', attrHtml || '<span class="plan-text-muted">(미작성)</span>'));

  elPlanPrd.appendChild(wrap);
}

// --- Features tab ---

function renderFeatures(features) {
  renderFeatureTree(features);
  renderFeatureDir(features);
}

// Priority and status helpers
const PRIORITY_COLORS = { high: 'var(--priority-high)', med: 'var(--priority-medium)', low: 'var(--priority-low)' };
const STATUS_LABELS = { not_started: 'Not Started', in_progress: 'In Progress', complete: 'Complete', suspended: 'Suspended' };
const STATUS_CLASS = { not_started: 'status-not-started', in_progress: 'status-in-progress', complete: 'status-complete', suspended: 'status-suspended' };

// Tree render (CSS indented tree with connector lines)
function renderFeatureTree(features) {
  elFeatTree.innerHTML = '';
  if (!features || features.length === 0) {
    const msg = document.createElement('div');
    msg.className = 'plan-empty-hint';
    msg.textContent = 'No features defined.';
    elFeatTree.appendChild(msg);
    return;
  }
  const root = document.createElement('div');
  root.className = 'feat-tree-root';
  features.forEach(node => root.appendChild(buildTreeNode(node, 0)));
  elFeatTree.appendChild(root);
}

function buildTreeNode(node, depth) {
  const wrap = document.createElement('div');
  wrap.className = 'tree-node';
  wrap.dataset.depth = depth;

  const row = document.createElement('div');
  row.className = 'tree-node-row';
  row.style.paddingLeft = (depth * 20 + 8) + 'px';
  row.setAttribute('tabindex', '0');

  // priority dot
  const dot = document.createElement('span');
  dot.className = 'tree-priority-dot';
  dot.style.background = PRIORITY_COLORS[node.priority] || 'var(--color-text-dim)';
  dot.title = 'Priority: ' + (node.priority || 'med');
  row.appendChild(dot);

  // id chip
  const idChip = document.createElement('span');
  idChip.className = 'tree-node-id';
  idChip.textContent = node.id || '';
  row.appendChild(idChip);

  // title
  const title = document.createElement('span');
  title.className = 'tree-node-title';
  title.textContent = node.title || '(untitled)';
  row.appendChild(title);

  // status badge
  const statusBadge = document.createElement('span');
  statusBadge.className = 'tree-status-badge ' + (STATUS_CLASS[node.status] || '');
  statusBadge.textContent = STATUS_LABELS[node.status] || node.status || '';
  row.appendChild(statusBadge);

  // Keyboard a11y: Enter/Space activates same as click (WCAG 2.1.1).
  // P2-a: tree row selection updates selectedDirNode + dir detail only;
  // does NOT rebuild the Directory list (hidden panel — avoid unnecessary DOM churn).
  function activateTreeNode() {
    state.selectedDirNode = node;
    renderDirDetail(node);
  }
  row.addEventListener('click', activateTreeNode);
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateTreeNode();
    }
  });

  wrap.appendChild(row);

  // children
  const children = node.children || [];
  if (children.length > 0) {
    const childWrap = document.createElement('div');
    childWrap.className = 'tree-children';
    children.forEach(child => childWrap.appendChild(buildTreeNode(child, depth + 1)));
    wrap.appendChild(childWrap);
  }

  return wrap;
}

// Find a feature node by id in the tree (DOD 4)
function findFeatureNodeById(features, id) {
  for (const node of features) {
    if (node.id === id) return node;
    const found = findFeatureNodeById(node.children || [], id);
    if (found) return found;
  }
  return null;
}

// Directory render (2-panel: list + detail)
function renderFeatureDir(features) {
  elDirList.innerHTML = '';
  if (!features || features.length === 0) {
    const msg = document.createElement('div');
    msg.className = 'plan-empty-hint';
    msg.textContent = 'No features defined.';
    elDirList.appendChild(msg);
    return;
  }

  // DOD 4: on refresh, re-resolve selected node from fresh features
  if (state.selectedDirNode) {
    const refreshed = findFeatureNodeById(features, state.selectedDirNode.id);
    if (refreshed) {
      state.selectedDirNode = refreshed;
      renderDirDetail(refreshed);
    } else {
      // node no longer exists — deselect
      state.selectedDirNode = null;
      elDirDetailBody.innerHTML = '<div class="plan-empty-hint">목록에서 항목을 선택하면 상세 내용이 표시됩니다.</div>';
    }
  }

  features.forEach(node => elDirList.appendChild(buildDirListItem(node, 0)));

  // Auto-select first node if no selection yet (DOD 3)
  if (!state.selectedDirNode && features.length > 0) {
    state.selectedDirNode = features[0];
    renderDirDetail(features[0]);
    // Re-render list to reflect active state
    elDirList.innerHTML = '';
    features.forEach(node => elDirList.appendChild(buildDirListItem(node, 0)));
  }
}

function buildDirListItem(node, depth) {
  const wrap = document.createElement('div');
  wrap.className = 'dir-item-wrap';

  const row = document.createElement('div');
  row.className = 'dir-item-row' + (state.selectedDirNode && state.selectedDirNode.id === node.id ? ' active' : '');
  row.style.paddingLeft = (depth * 16 + 10) + 'px';
  row.setAttribute('tabindex', '0');

  const dot = document.createElement('span');
  dot.className = 'tree-priority-dot';
  dot.style.background = PRIORITY_COLORS[node.priority] || 'var(--color-text-dim)';
  dot.title = 'Priority: ' + (node.priority || 'med');
  row.appendChild(dot);

  const label = document.createElement('span');
  label.className = 'dir-item-label';
  label.textContent = (node.id ? node.id + ' ' : '') + (node.title || '');
  row.appendChild(label);

  const statusBadge = document.createElement('span');
  statusBadge.className = 'tree-status-badge ' + (STATUS_CLASS[node.status] || '');
  statusBadge.textContent = STATUS_LABELS[node.status] || node.status || '';
  row.appendChild(statusBadge);

  function activateDirNode() {
    state.selectedDirNode = node;
    renderDirDetail(node);
    // re-render list to update active state
    const features = (state.plan && state.plan.features) || [];
    elDirList.innerHTML = '';
    features.forEach(n => elDirList.appendChild(buildDirListItem(n, 0)));
  }
  row.addEventListener('click', activateDirNode);
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateDirNode();
    }
  });

  wrap.appendChild(row);

  const children = node.children || [];
  if (children.length > 0) {
    const childWrap = document.createElement('div');
    childWrap.className = 'dir-children';
    children.forEach(child => childWrap.appendChild(buildDirListItem(child, depth + 1)));
    wrap.appendChild(childWrap);
  }

  return wrap;
}

function renderDirDetail(node) {
  elDirDetailBody.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'dir-detail-header';
  const idEl = document.createElement('span');
  idEl.className = 'dir-detail-id';
  idEl.textContent = node.id || '';
  const titleEl = document.createElement('h3');
  titleEl.className = 'dir-detail-title';
  titleEl.textContent = node.title || '(untitled)';
  header.appendChild(idEl);
  header.appendChild(titleEl);
  elDirDetailBody.appendChild(header);

  // meta row
  const meta = document.createElement('div');
  meta.className = 'dir-detail-meta';

  const prioEl = document.createElement('span');
  prioEl.className = 'dir-meta-chip';
  const dot = document.createElement('span');
  dot.className = 'tree-priority-dot';
  dot.style.background = PRIORITY_COLORS[node.priority] || 'var(--color-text-dim)';
  prioEl.appendChild(dot);
  prioEl.appendChild(document.createTextNode('Priority: ' + (node.priority || 'med')));
  meta.appendChild(prioEl);

  const statusEl = document.createElement('span');
  statusEl.className = 'tree-status-badge dir-meta-status ' + (STATUS_CLASS[node.status] || '');
  statusEl.textContent = STATUS_LABELS[node.status] || node.status || '';
  meta.appendChild(statusEl);

  if (node.roles && node.roles.length > 0) {
    const rolesEl = document.createElement('span');
    rolesEl.className = 'dir-meta-chip';
    rolesEl.textContent = 'Roles: ' + node.roles.join(', ');
    meta.appendChild(rolesEl);
  }

  elDirDetailBody.appendChild(meta);

  // description
  if (node.description) {
    const sec = document.createElement('div');
    sec.className = 'dir-detail-section';
    const lbl = document.createElement('div');
    lbl.className = 'detail-label';
    lbl.textContent = 'Description';
    const val = document.createElement('div');
    val.className = 'dir-detail-text';
    val.innerHTML = mdToHtml(node.description);
    sec.appendChild(lbl);
    sec.appendChild(val);
    elDirDetailBody.appendChild(sec);
  }

  // acceptance
  if (node.acceptance) {
    const sec = document.createElement('div');
    sec.className = 'dir-detail-section';
    const lbl = document.createElement('div');
    lbl.className = 'detail-label';
    lbl.textContent = 'Acceptance';
    const val = document.createElement('div');
    val.className = 'dir-detail-text';
    val.innerHTML = mdToHtml(node.acceptance);
    sec.appendChild(lbl);
    sec.appendChild(val);
    elDirDetailBody.appendChild(sec);
  }

  // ticket cross-link (text display)
  if (node.ticket !== undefined && node.ticket !== null) {
    const sec = document.createElement('div');
    sec.className = 'dir-detail-section';
    const lbl = document.createElement('div');
    lbl.className = 'detail-label';
    lbl.textContent = 'Linked Ticket';
    const val = document.createElement('div');
    val.className = 'detail-value';
    val.textContent = String(node.ticket);
    sec.appendChild(lbl);
    sec.appendChild(val);
    elDirDetailBody.appendChild(sec);
  }
}

// ===== User Flow (Cytoscape) =====

// Flow layout constants — shared between computeSwimlanPositions and renderSwimlanOverlay
const FLOW_BAND_HEIGHT = 140;  // px per swimlane band (must match computeSwimlanPositions)

// Node type visual config — manyfast palette (light canvas)
const FLOW_NODE_STYLES = {
  start:   { bg: '#2b2b33', color: '#ffffff', shape: 'roundrectangle', border: '#1a1a22', borderWidth: 0 },
  section: { bg: '#7c5cff', color: '#ffffff', shape: 'roundrectangle', border: '#6346e0', borderWidth: 0 },
  page:    { bg: '#ece9ff', color: '#2d2060', shape: 'roundrectangle', border: '#c4b8ff', borderWidth: 1.5 },
  action:  { bg: '#ffffff', color: '#374151', shape: 'roundrectangle', border: '#d1d5db', borderWidth: 1.5 },
};
const FLOW_NODE_DEFAULT = { bg: '#e5e7eb', color: '#374151', shape: 'roundrectangle', border: '#d1d5db', borderWidth: 1 };

// Reference to swimlane overlay div (DOM, populated after Cy init)
let elFlowSwimlaneOverlay = null;

function destroyCy() {
  if (state.cyInstance) {
    try { state.cyInstance.destroy(); } catch (_) { /* ignore */ }
    state.cyInstance = null;
    state.cyFlowFingerprint = null;
  }
  // Clear swimlane overlay
  if (elFlowSwimlaneOverlay) {
    elFlowSwimlaneOverlay.innerHTML = '';
  }
}

// Compute a string fingerprint of a flow's nodes/edges for change detection (DOD 11)
function flowFingerprint(flow) {
  if (!flow) return '';
  const nodes = (flow.nodes || []).map(n => n.id + ':' + (n.type || '') + ':' + (n.label || '')).sort().join('|');
  const edges = (flow.edges || []).map(e => e.from + '->' + e.to + ':' + (e.label || '')).sort().join('|');
  return flow.id + '$$' + nodes + '$$' + edges;
}

// Build ordered section list from nodes (order of first appearance)
function buildSectionList(nodes) {
  const seen = [];
  const seenSet = new Set();
  for (const n of nodes) {
    const sec = (n.section && String(n.section).trim()) || '';
    if (!seenSet.has(sec)) {
      seenSet.add(sec);
      seen.push(sec);
    }
  }
  return seen; // ['진입 / 온보딩', '저장', ...] or [''] for no-section flows
}

// Compute swimlane-aware preset positions using a single global dagre for X (rank),
// then override Y per section band (P1: cross-band connector routing fix).
// Approach A: one global dagre(LR) → X coordinates are globally aligned across all sections,
// so cross-band edges are short and connect near nodes rather than through a central spine.
// POLISH3: per-band X shift removes staircase drift; Y distribution spreads parallel nodes.
function computeSwimlanPositions(nodes, edges, sections) {
  // Constants
  const BAND_HEIGHT = FLOW_BAND_HEIGHT;  // shared with overlay renderer
  const BAND_PADDING = 22;   // px top/bottom padding within band
  const LEFT_LABEL_WIDTH = 120; // px for lane label area on left
  const NODE_SEP = 40;
  const RANK_SEP = 80;
  const BAND_X_OFFSET = 80;  // px from left-label edge where band content starts

  const posMap = {};
  const hasDagre = (typeof dagre !== 'undefined');

  if (sections.length <= 1) {
    // No swimlanes or single section — run a single dagre
    if (!hasDagre) {
      // Fallback: grid layout
      nodes.forEach((n, i) => {
        posMap[n.id] = { x: LEFT_LABEL_WIDTH + BAND_X_OFFSET + i * 140, y: BAND_HEIGHT / 2 };
      });
      return posMap;
    }
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: NODE_SEP, ranksep: RANK_SEP, marginx: 20, marginy: 20 });
    g.setDefaultEdgeLabel(() => ({}));
    nodes.forEach(n => g.setNode(n.id, { width: 110, height: 38 }));
    edges.forEach(e => {
      try { g.setEdge(e.from, e.to); } catch (_) { /* skip invalid */ }
    });
    dagre.layout(g);
    nodes.forEach(n => {
      const nd = g.node(n.id);
      if (nd) posMap[n.id] = { x: LEFT_LABEL_WIDTH + nd.x, y: nd.y };
      else posMap[n.id] = { x: LEFT_LABEL_WIDTH + BAND_X_OFFSET, y: BAND_HEIGHT / 2 };
    });
    return posMap;
  }

  // Multi-section (swimlanes): global dagre for X alignment, Y overridden per band.
  // This ensures cross-band edges (e.g. a_grant→cap_home) are short — both endpoints
  // share globally consistent X ranks rather than each section resetting to X=0.
  if (!hasDagre) {
    // Fallback without dagre: simple per-band grid
    sections.forEach((sec, si) => {
      const secNodes = nodes.filter(n => {
        const ns = n.section ? String(n.section).trim() : '';
        return ns === sec;
      });
      const bandCenterY = si * BAND_HEIGHT + BAND_PADDING + (BAND_HEIGHT - 2 * BAND_PADDING) / 2;
      secNodes.forEach((n, i) => {
        posMap[n.id] = { x: LEFT_LABEL_WIDTH + BAND_X_OFFSET + i * 140, y: bandCenterY };
      });
    });
    return posMap;
  }

  // Step 1: run a single global dagre with all nodes + all edges to obtain X (rank) positions
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: NODE_SEP, ranksep: RANK_SEP, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach(n => g.setNode(n.id, { width: 110, height: 38 }));
  edges.forEach(e => {
    try { g.setEdge(e.from, e.to); } catch (_) { /* skip invalid */ }
  });
  dagre.layout(g);

  // Step 2: build a section-index lookup for Y placement
  const sectionIndex = {};
  sections.forEach((sec, si) => { sectionIndex[sec] = si; });

  // Step 3: collect per-band node entries (dagreX, dagreY) for X-shift and Y distribution
  const bandNodes = {}; // sec → [{nodeId, dagreX, dagreY}]
  nodes.forEach(n => {
    const nd = g.node(n.id);
    const sec = n.section ? String(n.section).trim() : (sections[0] || '');
    if (!bandNodes[sec]) bandNodes[sec] = [];
    bandNodes[sec].push({ nodeId: n.id, dagreX: nd ? nd.x : BAND_X_OFFSET, dagreY: nd ? nd.y : 0 });
  });

  // Step 4: for each band, compute X-shift so the leftmost node starts at BAND_X_OFFSET
  // (removes staircase drift: bands in the middle of the flow no longer start far right)
  const bandXShift = {};
  sections.forEach(sec => {
    const entries = bandNodes[sec] || [];
    if (entries.length === 0) { bandXShift[sec] = 0; return; }
    const minX = Math.min(...entries.map(e => e.dagreX));
    bandXShift[sec] = BAND_X_OFFSET - minX;
  });

  // Step 5: for each band, group nodes by their (shifted) dagre X rank bucket and
  // distribute them vertically within the band height.
  // Nodes at the same X rank are spread evenly; single nodes center in the band.
  const bandInnerH = BAND_HEIGHT - 2 * BAND_PADDING;
  const NODE_H_BUCKET = 60; // px: nodes within this X-distance are in the same "rank column"

  sections.forEach(sec => {
    const si = sectionIndex[sec] !== undefined ? sectionIndex[sec] : 0;
    const bandTopY = si * BAND_HEIGHT + BAND_PADDING;
    const shift = bandXShift[sec] || 0;
    const entries = bandNodes[sec] || [];

    // Group entries into rank columns by shifted X (bucket by NODE_H_BUCKET)
    const columns = []; // [{shiftedX, entries:[...]}]
    entries.forEach(e => {
      const sx = e.dagreX + shift;
      let col = columns.find(c => Math.abs(c.shiftedX - sx) < NODE_H_BUCKET);
      if (!col) { col = { shiftedX: sx, entries: [] }; columns.push(col); }
      col.entries.push(e);
    });

    // Distribute Y within each column
    // Sort by dagreY so parallel nodes at the same rank column are ordered
    // top-to-bottom deterministically (insertion order varied by graph traversal).
    columns.forEach(col => {
      col.entries.sort((a, b) => a.dagreY - b.dagreY);
      const count = col.entries.length;
      col.entries.forEach((e, i) => {
        let y;
        if (count === 1) {
          // Single node: center in band
          y = bandTopY + bandInnerH / 2;
        } else {
          // Multiple: spread evenly across inner band height
          y = bandTopY + (bandInnerH / (count - 1)) * i;
          // Clamp to avoid touching padding edges
          y = Math.max(bandTopY + 8, Math.min(bandTopY + bandInnerH - 8, y));
        }
        posMap[e.nodeId] = {
          x: LEFT_LABEL_WIDTH + col.shiftedX,
          y,
        };
      });
    });
  });

  return posMap;
}

// Render the swimlane label/divider overlay DOM
function renderSwimlanOverlay(sections, cyInstance) {
  if (!elFlowSwimlaneOverlay) return;
  elFlowSwimlaneOverlay.innerHTML = '';

  if (sections.length <= 1 && sections[0] === '') return; // no sections

  const BAND_HEIGHT = FLOW_BAND_HEIGHT;  // must match computeSwimlanPositions
  const PAN_Y = cyInstance ? cyInstance.pan().y : 0;
  const ZOOM = cyInstance ? cyInstance.zoom() : 1;

  sections.forEach((sec, si) => {
    if (!sec) return; // skip unnamed band

    const topPx = si * BAND_HEIGHT * ZOOM + PAN_Y;

    // Divider (top of each band except first)
    if (si > 0) {
      const divider = document.createElement('div');
      divider.className = 'flow-lane-divider';
      divider.style.top = topPx + 'px';
      elFlowSwimlaneOverlay.appendChild(divider);
    }

    // Label
    const label = document.createElement('div');
    label.className = 'flow-lane-label';
    label.textContent = sec;
    label.style.top = topPx + 'px';
    label.style.height = (BAND_HEIGHT * ZOOM) + 'px';
    elFlowSwimlaneOverlay.appendChild(label);
  });
}

function renderFlow() {
  const plan = state.plan;

  // exists == false or no plan
  if (!plan || !plan.exists) {
    elFlowSelectorBar.classList.add('hidden');
    elFlowLegend.classList.add('hidden');
    elFlowNodePopover.classList.add('hidden');
    destroyCy();
    state.cyFlowFingerprint = null;
    elFlowEmpty.textContent = '아직 기획이 시작되지 않았습니다.';
    elFlowEmpty.classList.remove('hidden');
    return;
  }

  const flows = plan.flows || [];
  if (flows.length === 0) {
    elFlowSelectorBar.classList.add('hidden');
    elFlowLegend.classList.add('hidden');
    elFlowNodePopover.classList.add('hidden');
    destroyCy();
    state.cyFlowFingerprint = null;
    elFlowEmpty.textContent = '이 기획에는 아직 User Flow가 없습니다.';
    elFlowEmpty.classList.remove('hidden');
    return;
  }

  // Flow selector: show when >= 2
  if (flows.length >= 2) {
    elFlowSelectorBar.classList.remove('hidden');
    elFlowSelect.innerHTML = '';
    flows.forEach(f => {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.name || f.id;
      if (f.id === state.activeFlowId) opt.selected = true;
      elFlowSelect.appendChild(opt);
    });
  } else {
    elFlowSelectorBar.classList.add('hidden');
  }

  // Find active flow
  let flow = flows.find(f => f.id === state.activeFlowId);
  if (!flow) {
    flow = flows[0];
    state.activeFlowId = flow.id;
    if (elFlowSelect.value !== flow.id) elFlowSelect.value = flow.id;
  }

  // Viewport preservation: if flow unchanged and instance alive, skip rebuild
  const fp = flowFingerprint(flow);
  if (state.cyInstance && fp === state.cyFlowFingerprint) {
    elFlowEmpty.classList.add('hidden');
    elFlowLegend.classList.remove('hidden');
    elFlowNodePopover.classList.add('hidden');
    return;
  }

  // Full rebuild
  elFlowEmpty.classList.add('hidden');
  elFlowLegend.classList.add('hidden');
  elFlowNodePopover.classList.add('hidden');
  destroyCy();

  const nodes = flow.nodes || [];
  const edges = flow.edges || [];

  // Validate edge refs
  const nodeIds = new Set(nodes.map(n => n.id));
  const validEdges = edges.filter(e => nodeIds.has(e.from) && nodeIds.has(e.to));

  // Graceful: if Cytoscape not loaded (offline CDN)
  if (typeof cytoscape === 'undefined') {
    elFlowEmpty.textContent = '그래프 라이브러리를 불러오지 못했습니다. 네트워크 연결을 확인해 주세요.';
    elFlowEmpty.classList.remove('hidden');
    return;
  }

  // Build section list (order of first appearance)
  const sections = buildSectionList(nodes);
  const hasSections = sections.length > 1 || sections[0] !== '';

  // Compute swimlane positions (dagre per-section + Y offset)
  const posMap = computeSwimlanPositions(nodes, validEdges, sections);

  // Build elements with preset positions
  const elements = [
    ...nodes.map(n => ({
      group: 'nodes',
      data: { id: n.id, label: n.label || n.id, type: n.type || 'action' },
      position: posMap[n.id] || { x: 100, y: 100 },
    })),
    ...validEdges.map((e, i) => ({
      group: 'edges',
      data: {
        id: `e_${i}_${e.from}_${e.to}`,
        source: e.from,
        target: e.to,
        label: e.label || '',
      },
    })),
  ];

  // Cytoscape stylesheets — manyfast light canvas palette
  const stylesheet = [
    {
      selector: 'node',
      style: {
        'label': 'data(label)',
        'text-valign': 'center',
        'text-halign': 'center',
        'font-size': '11px',
        'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        'color': FLOW_NODE_DEFAULT.color,
        'text-wrap': 'wrap',
        'text-max-width': '90px',
        'width': 'label',
        'height': 'label',
        'padding': '9px 14px',
        'background-color': FLOW_NODE_DEFAULT.bg,
        'border-color': FLOW_NODE_DEFAULT.border,
        'border-width': FLOW_NODE_DEFAULT.borderWidth,
        'shape': FLOW_NODE_DEFAULT.shape,
        'corner-radius': '6px',
        'shadow-blur': 4,
        'shadow-color': 'rgba(0,0,0,0.08)',
        'shadow-opacity': 1,
      },
    },
    // start node: dark solid, white text, rounded rect
    {
      selector: 'node[type="start"]',
      style: {
        'background-color': FLOW_NODE_STYLES.start.bg,
        'border-color': FLOW_NODE_STYLES.start.border,
        'border-width': FLOW_NODE_STYLES.start.borderWidth,
        'color': FLOW_NODE_STYLES.start.color,
        'shape': FLOW_NODE_STYLES.start.shape,
        'corner-radius': '6px',
      },
    },
    // section node: purple solid, white text
    {
      selector: 'node[type="section"]',
      style: {
        'background-color': FLOW_NODE_STYLES.section.bg,
        'border-color': FLOW_NODE_STYLES.section.border,
        'border-width': FLOW_NODE_STYLES.section.borderWidth,
        'color': FLOW_NODE_STYLES.section.color,
        'shape': FLOW_NODE_STYLES.section.shape,
        'corner-radius': '6px',
      },
    },
    // page node: lavender fill, dark text, light border
    {
      selector: 'node[type="page"]',
      style: {
        'background-color': FLOW_NODE_STYLES.page.bg,
        'border-color': FLOW_NODE_STYLES.page.border,
        'border-width': FLOW_NODE_STYLES.page.borderWidth,
        'color': FLOW_NODE_STYLES.page.color,
        'shape': FLOW_NODE_STYLES.page.shape,
        'corner-radius': '6px',
      },
    },
    // action node: white bg, gray border, gray text, large corner-radius (pill)
    {
      selector: 'node[type="action"]',
      style: {
        'background-color': FLOW_NODE_STYLES.action.bg,
        'border-color': FLOW_NODE_STYLES.action.border,
        'border-width': FLOW_NODE_STYLES.action.borderWidth,
        'color': FLOW_NODE_STYLES.action.color,
        'shape': FLOW_NODE_STYLES.action.shape,
        'corner-radius': '20px',
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-color': '#7c5cff',
        'border-width': '2.5px',
      },
    },
    {
      selector: 'edge',
      style: {
        'width': 1.5,
        'line-color': '#c4c9d4',
        'target-arrow-color': '#c4c9d4',
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.9,
        'curve-style': 'taxi',
        'taxi-direction': 'horizontal',
        'taxi-turn': '60px',
        'label': 'data(label)',
        'font-size': '10px',
        'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        'color': '#6b7280',
        'text-background-color': '#f0f2f5',
        'text-background-opacity': 0.9,
        'text-background-padding': '2px',
      },
    },
  ];

  try {
    state.cyInstance = cytoscape({
      container: elFlowCanvas,
      elements,
      style: stylesheet,
      layout: { name: 'preset' },
      userZoomingEnabled: true,
      userPanningEnabled: true,
      boxSelectionEnabled: false,
      autounselectify: false,
    });

    // After layout: fit and render swimlane overlay (40px padding = larger nodes)
    state.cyInstance.fit(undefined, 40);

    // Swimlane overlay (initial render)
    if (hasSections) {
      renderSwimlanOverlay(sections, state.cyInstance);
    }

    // Update overlay on pan/zoom
    state.cyInstance.on('viewport', () => {
      if (hasSections) renderSwimlanOverlay(sections, state.cyInstance);
    });

    // Node click → popover
    state.cyInstance.on('tap', 'node', function(evt) {
      const node = evt.target;
      const data = node.data();
      const pos = node.renderedPosition();
      showFlowNodePopover(data, pos);
    });

    // Tap background → close popover
    state.cyInstance.on('tap', function(evt) {
      if (evt.target === state.cyInstance) {
        elFlowNodePopover.classList.add('hidden');
      }
    });

    // Show legend
    elFlowLegend.classList.remove('hidden');
    state.cyFlowFingerprint = fp;

  } catch (err) {
    destroyCy();
    state.cyFlowFingerprint = null;
    elFlowEmpty.textContent = '플로우 렌더 중 오류가 발생했습니다: ' + err.message;
    elFlowEmpty.classList.remove('hidden');
  }
}

function showFlowNodePopover(data, renderedPos) {
  const typeLabel = { start: '시작', section: '섹션 최상위 페이지', page: '페이지', action: '행동' };
  elFlowNodePopover.innerHTML = '';

  const title = document.createElement('div');
  title.className = 'flow-popover-label';
  title.textContent = data.label || data.id;

  const type = document.createElement('div');
  type.className = 'flow-popover-type';
  type.textContent = typeLabel[data.type] || data.type;

  const cfg = FLOW_NODE_STYLES[data.type] || FLOW_NODE_DEFAULT;
  const dot = document.createElement('span');
  dot.className = 'flow-popover-dot';
  dot.style.background = cfg.bg;
  dot.style.border = cfg.borderWidth > 0 ? ('1px solid ' + cfg.border) : 'none';

  type.prepend(dot);
  elFlowNodePopover.appendChild(title);
  elFlowNodePopover.appendChild(type);

  // Position relative to #plan-flow (popover is a sibling of flow-canvas)
  const canvasRect = elFlowCanvas.getBoundingClientRect();
  const planFlowRect = elPlanFlow.getBoundingClientRect();
  const left = (canvasRect.left - planFlowRect.left) + renderedPos.x + 16;
  const top  = (canvasRect.top  - planFlowRect.top)  + renderedPos.y - 10;

  elFlowNodePopover.style.left = left + 'px';
  elFlowNodePopover.style.top  = top  + 'px';
  elFlowNodePopover.classList.remove('hidden');
}

// Plan sub-tab switching
function setPlanSubTab(tab) {
  state.planSubTab = tab;
  elPlanTabPrd.classList.toggle('active', tab === 'prd');
  elPlanTabFeatures.classList.toggle('active', tab === 'features');
  elPlanTabFlow.classList.toggle('active', tab === 'flow');
  elPlanTabPrd.setAttribute('aria-selected', tab === 'prd' ? 'true' : 'false');
  elPlanTabFeatures.setAttribute('aria-selected', tab === 'features' ? 'true' : 'false');
  elPlanTabFlow.setAttribute('aria-selected', tab === 'flow' ? 'true' : 'false');
  elPlanPrd.classList.toggle('hidden', tab !== 'prd');
  elPlanFeatures.classList.toggle('hidden', tab !== 'features');
  elPlanFlow.classList.toggle('hidden', tab !== 'flow');
  // Show compact segment bar only when Features tab is active
  if (elFeaturesSegmentBar) {
    elFeaturesSegmentBar.classList.toggle('hidden', tab !== 'features');
  }
  // Render Cytoscape when flow tab becomes visible (canvas needs visible DOM)
  if (tab === 'flow') {
    renderFlow();
  }
}

// Features sub-tab switching (Tree / Directory compact segment)
function setFeatSubTab(tab) {
  state.featSubTab = tab;
  elFeatTabTree.classList.toggle('active', tab === 'tree');
  elFeatTabDir.classList.toggle('active', tab === 'directory');
  elFeatTabTree.setAttribute('aria-selected', tab === 'tree' ? 'true' : 'false');
  elFeatTabDir.setAttribute('aria-selected', tab === 'directory' ? 'true' : 'false');
  elFeatTree.classList.toggle('hidden', tab !== 'tree');
  elFeatDir.classList.toggle('hidden', tab !== 'directory');
}

// ===== Render: detail panel =====
function hideDetail() {
  elDetailPanel.classList.add('hidden');
}

function showDetailLoading(ticketId) {
  elDetailPanel.classList.remove('hidden');
  elDetailTitle.textContent = ticketId || 'Loading...';
  elDetailBody.innerHTML = `
    <div id="detail-loading">
      <div class="loading-spinner"></div>
      <span>Loading ticket...</span>
    </div>
  `;
}

function renderDetailError(ticketId, msg) {
  elDetailPanel.classList.remove('hidden');
  elDetailTitle.textContent = ticketId || 'Error';
  elDetailBody.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'error-box';
  box.textContent = 'Failed to load ticket: ' + msg;
  elDetailBody.appendChild(box);
}

function renderDetail(ticket) {
  elDetailPanel.classList.remove('hidden');
  elDetailTitle.textContent = ticket.id || 'Ticket';
  elDetailBody.innerHTML = '';

  // Meta row
  const meta = document.createElement('div');
  meta.className = 'detail-section';
  const metaRow = document.createElement('div');
  metaRow.className = 'detail-meta';
  metaRow.appendChild(metaItem('status', ticket.status));
  metaRow.appendChild(metaItem('owner', ticket.owner));
  if (ticket.priority) metaRow.appendChild(metaItem('priority', ticket.priority));
  if (ticket.tdd) metaRow.appendChild(metaItem('tdd', ticket.tdd));
  if (ticket.test_owner) metaRow.appendChild(metaItem('test_owner', ticket.test_owner));
  if (ticket.impl_owner) metaRow.appendChild(metaItem('impl_owner', ticket.impl_owner));
  meta.appendChild(metaRow);
  elDetailBody.appendChild(meta);

  // Goal
  if (ticket.goal) {
    elDetailBody.appendChild(textSection('Goal', ticket.goal));
  }

  // Context
  if (ticket.context) {
    elDetailBody.appendChild(textSection('Context', ticket.context));
  }

  // Constraints
  if (ticket.constraints) {
    elDetailBody.appendChild(textSection('Constraints', ticket.constraints));
  }

  // DoD
  if (ticket.dod && Array.isArray(ticket.dod) && ticket.dod.length > 0) {
    elDetailBody.appendChild(listSection('Definition of Done', ticket.dod, false));
  } else if (ticket.dod && typeof ticket.dod === 'string') {
    elDetailBody.appendChild(textSection('Definition of Done', ticket.dod));
  }

  // Files
  if (ticket.files && Array.isArray(ticket.files) && ticket.files.length > 0) {
    elDetailBody.appendChild(listSection('Files', ticket.files, true));
  }

  // Deps
  if (ticket.deps && Array.isArray(ticket.deps) && ticket.deps.length > 0) {
    elDetailBody.appendChild(listSection('Dependencies', ticket.deps, false));
  }

  // Gates
  if (ticket.gates) {
    elDetailBody.appendChild(textSection('Gates', Array.isArray(ticket.gates) ? ticket.gates.join(', ') : ticket.gates));
  }

  // Verify
  if (ticket.verify) {
    elDetailBody.appendChild(textSection('Verify', ticket.verify));
  }

  // Transition history
  const history = ticket._transition_history;
  if (history && Array.isArray(history) && history.length > 0) {
    elDetailBody.appendChild(historySection(history));
  }
}

function metaItem(key, value) {
  const el = document.createElement('div');
  el.className = 'detail-meta-item';
  const k = document.createElement('span');
  k.className = 'detail-meta-key';
  k.textContent = key + ':';
  const v = document.createElement('span');
  v.className = 'detail-meta-val';
  v.textContent = value != null ? String(value) : '—';
  el.appendChild(k);
  el.appendChild(v);
  return el;
}

function textSection(label, text) {
  const sec = document.createElement('div');
  sec.className = 'detail-section';
  const lbl = document.createElement('div');
  lbl.className = 'detail-label';
  lbl.textContent = label;
  const val = document.createElement('div');
  val.className = 'detail-value';
  val.textContent = typeof text === 'string' ? text : String(text);
  sec.appendChild(lbl);
  sec.appendChild(val);
  return sec;
}

function listSection(label, items, isFile) {
  const sec = document.createElement('div');
  sec.className = 'detail-section';
  const lbl = document.createElement('div');
  lbl.className = 'detail-label';
  lbl.textContent = label;
  const list = document.createElement('ul');
  list.className = 'detail-list';
  for (const item of items) {
    const li = document.createElement('li');
    if (isFile) li.className = 'file-item';
    li.textContent = typeof item === 'string' ? item : JSON.stringify(item);
    list.appendChild(li);
  }
  sec.appendChild(lbl);
  sec.appendChild(list);
  return sec;
}

function historySection(history) {
  const sec = document.createElement('div');
  sec.className = 'detail-section';
  const lbl = document.createElement('div');
  lbl.className = 'detail-label';
  lbl.textContent = 'Transition History';
  sec.appendChild(lbl);

  const table = document.createElement('table');
  table.className = 'history-table';

  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  for (const col of ['When', 'Status', 'By', 'Note']) {
    const th = document.createElement('th');
    th.textContent = col;
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const entry of history) {
    const tr = document.createElement('tr');
    const when = entry.ts || '';
    const status = entry.status || '';
    const by = entry.actor || '';
    const note = (entry.reason || '') + (entry.override ? ' [override]' : '');
    for (const val of [when, status, by, note]) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  sec.appendChild(table);
  return sec;
}

// ===== Render: auto-refresh button =====
function renderAutoRefreshBtn() {
  if (state.autoRefresh) {
    elAutoRefreshBtn.classList.add('active');
    const countdown = state.autoRefreshCountdown > 0 ? ` (${state.autoRefreshCountdown}s)` : '';
    elCountdown.textContent = countdown;
  } else {
    elAutoRefreshBtn.classList.remove('active');
    elCountdown.textContent = '';
  }
}

// ===== Event handlers =====
function onRefreshClick() {
  refresh();
}

function onAutoRefreshToggle() {
  toggleAutoRefresh();
}

function onDetailClose() {
  hideDetail();
  state.selectedCard = null;
  state.detail = null;
  document.querySelectorAll('.card.selected').forEach(c => c.classList.remove('selected'));
}

// ===== Boot =====
function init() {
  initRefs();

  elRefreshBtn.addEventListener('click', onRefreshClick);
  elAutoRefreshBtn.addEventListener('click', onAutoRefreshToggle);
  elViewBoardBtn.addEventListener('click', () => setViewMode('board'));
  elViewBlueprintBtn.addEventListener('click', () => setViewMode('blueprint'));
  elViewPlanBtn.addEventListener('click', () => setViewMode('plan'));
  $('detail-close').addEventListener('click', onDetailClose);

  // Plan sub-tabs
  elPlanTabPrd.addEventListener('click', () => setPlanSubTab('prd'));
  elPlanTabFeatures.addEventListener('click', () => setPlanSubTab('features'));
  elPlanTabFlow.addEventListener('click', () => setPlanSubTab('flow'));

  // Flow selector dropdown
  elFlowSelect.addEventListener('change', () => {
    state.activeFlowId = elFlowSelect.value;
    renderFlow();
  });

  // Features sub-tabs
  elFeatTabTree.addEventListener('click', () => setFeatSubTab('tree'));
  elFeatTabDir.addEventListener('click', () => setFeatSubTab('directory'));

  loadProjects();
}

document.addEventListener('DOMContentLoaded', init);
