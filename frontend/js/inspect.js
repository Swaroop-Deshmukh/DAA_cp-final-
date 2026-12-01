/**
 * Inspect page (#/inspect/<tick>): one frozen instant, explained in full.
 *
 * Loads /api/inspector/snapshot/<tick> (snapshot + C++ trace), replays the trace step by step on its own
 * graph, and fills the four explanation tabs. Opening this page never changes the simulation itself.
 */

import { ApiService } from './api.js';
import { FlowGraph, liveState } from './graph.js';
import { buildSteps } from './trace.js';
import { computeChecks } from './checks.js';
import { renderInspectHeader, renderDecision, renderSteps, renderCosts, renderTerms } from './sidebar.js';
import { REGIONS, esc, mmss, toast, $, $$ } from './format.js';

const I = {
  graph: null, history: [], tick: null,
  snap: null, trace: null, steps: [], index: 0, replayStrategy: null, region: REGIONS[0],
  tab: 'decision', timer: null, loadToken: 0,
};

export const Inspector = {
  init() {
    I.graph = new FlowGraph($('#graphInspect'));
    $$('#page-inspect .tabs [data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $$('#player [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
    $('#stepRange').addEventListener('input', (e) => go(+e.target.value));
    $('#inspTickSelect').addEventListener('change', (e) => { location.hash = `#/inspect/${e.target.value}`; });
    $('#btnOlder').addEventListener('click', () => neighbour(-1));
    $('#btnNewer').addEventListener('click', () => neighbour(+1));
    document.addEventListener('keydown', (e) => {
      if (!$('#page-inspect').classList.contains('active')) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); go('next'); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go('prev'); }
      if (e.code === 'Space') { e.preventDefault(); go('play'); }
    });
  },

  /** Open a tick (or the latest recorded one when tick is null). */
  async open(tick, latestTick) {
    stop();
    const token = ++I.loadToken;
    try {
      I.history = await ApiService.getInspectorHistory();
    } catch (e) { I.history = []; }
    if (token !== I.loadToken) return;
    if (!I.history.length) { showEmpty('No ticks recorded yet. Start the simulation on the Live page first.'); return; }
    const ticks = I.history.map(h => h.tick);
    let t = tick ?? latestTick ?? ticks[ticks.length - 1];
    if (!ticks.includes(t)) {
      toast(`Tick #${t} is no longer in memory (only the last ${ticks.length} ticks are kept). Showing the latest.`, 'warn');
      t = ticks[ticks.length - 1];
    }
    I.tick = t;                                   // track immediately so Older/Newer work while loading
    fillTickSelect(t);
    $('#inspHeadline').textContent = `Loading tick #${t} and re-running the C++ engine with tracing...`;
    try {
      const data = await ApiService.getInspectorSnapshot(t);
      if (token !== I.loadToken) return;
      I.tick = t;
      I.snap = data.snapshot;
      I.trace = data.trace;
      I.replayStrategy = null;
      I.steps = makeSteps(I.snap, I.trace);
      I.index = Math.max(0, I.steps.length - 1);     // start on the final plan
      I.region = firstChangedRegion(I.snap);
      $('#btnCompareThis').setAttribute('href', `#/compare/${t}`);
      renderAll();
    } catch (e) {
      showEmpty(`Could not load tick #${t}: ${esc(e.message)}`);
    }
  },

  leave() { stop(); },
  currentTick: () => I.tick,
};

// ------------------------------------------------------------------ helpers
function makeSteps(snap, trace) {
  const congestion = {};
  for (const c of snap.congested_links || []) congestion[`${c.region}|${c.server}`] = c.delay_ms;
  return buildSteps(trace, {
    demands: snap.demands, failed: new Set(snap.failed_servers || []), congestion,
    allowedRoutes: snap.decision?.allowed_routes,
  });
}

function firstChangedRegion(snap) {
  const act = (snap.explanation?.actions || []).find(a => REGIONS.some(r => a.startsWith(r)));
  return act ? REGIONS.find(r => act.startsWith(r)) : REGIONS[0];
}

function fillTickSelect(current) {
  $('#inspTickSelect').innerHTML = I.history.slice().reverse().map(h =>
    `<option value="${h.tick}" ${h.tick === current ? 'selected' : ''}>#${h.tick} · ${mmss(h.sim_time_sec)} · ${esc(h.phase)}${h.action === 'HOLD' ? '' : ` · ${esc(h.action.toLowerCase())}`}</option>`).join('');
  const i = I.history.findIndex(h => h.tick === current);
  $('#btnOlder').disabled = i <= 0;
  $('#btnNewer').disabled = i < 0 || i >= I.history.length - 1;
}

function neighbour(dir) {
  const i = I.history.findIndex(h => h.tick === I.tick);
  const n = I.history[i + dir];
  if (n) location.hash = `#/inspect/${n.tick}`;
}

function showEmpty(msg) {
  $('#inspTitle').textContent = 'Inspect a decision';
  $('#inspMeta').innerHTML = '';
  $('#inspHeadline').innerHTML = msg;
  ['#panelDecision', '#panelSteps', '#panelCosts', '#panelTerms'].forEach(id => { $(id).innerHTML = `<div class="inspect-empty">${msg}</div>`; });
}

// ------------------------------------------------------------------ rendering
function renderAll() {
  renderInspectHeader(I.snap);
  renderDecision(I.snap, computeChecks(I.snap));
  const onRegion = (r) => { I.region = r; renderCosts(I.snap, r, onRegion); };
  renderCosts(I.snap, I.region, onRegion);
  renderTerms(I.snap, I.steps);
  renderStepPanel();
  showTab(I.tab);
}

function renderStepPanel() {
  renderSteps($('#panelSteps'), { steps: I.steps, index: I.index, replayStrategy: I.replayStrategy, liveStrategy: I.snap.strategy }, onPanel);
  drawGraph();
}

function drawGraph() {
  const n = I.steps.length;
  const st = n ? I.steps[I.index] : null;
  const last = I.index === n - 1;
  I.graph.update(st ? { ...st.state, noParticles: false } : liveState(I.snap));
  const range = $('#stepRange');
  range.max = Math.max(0, n - 1);
  range.value = I.index;
  $('#playerLabel').textContent = n
    ? `Step ${I.index + 1} / ${n} · ${st.raw.phase.replace(/_/g, ' ').toLowerCase()}${last ? ' (final plan)' : ''}`
    : 'no trace';
  $('#graphModeInspect').innerHTML = `<span class="chip ${last ? '' : 'chip-accent'}">${last ? 'Final plan' : `Algorithm step ${I.index + 1} / ${n}`}</span>`;
  $('#btnPlaySteps').textContent = I.timer ? '❚❚ Pause' : '▶ Play';
}

function showTab(tab) {
  I.tab = tab;
  $$('#page-inspect .tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  $$('#page-inspect .tab-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab));
}

function go(where) {
  const n = I.steps.length;
  if (!n) return;
  if (where === 'play') { I.timer ? stop() : play(); drawGraph(); return; }
  if (typeof where === 'number') I.index = where;
  else if (where === 'first') I.index = 0;
  else if (where === 'prev') I.index = Math.max(0, I.index - 1);
  else if (where === 'next') I.index = Math.min(n - 1, I.index + 1);
  else if (where === 'last' || where === 'final') I.index = n - 1;
  if (where !== 'final' && I.tab !== 'steps') showTab('steps');
  renderStepPanel();
}

async function onPanel(sel) {
  if (typeof sel === 'number') { go(sel); return; }
  if (sel && sel.replay) {
    stop();
    try {
      if (sel.replay === I.snap.strategy) {
        I.steps = makeSteps(I.snap, I.trace);
        I.replayStrategy = null;
      } else {
        const res = await ApiService.replayInspector(I.snap.tick, sel.replay);
        I.steps = makeSteps(I.snap, res.trace);
        I.replayStrategy = sel.replay;
        toast(`${sel.replay} on tick #${I.snap.tick}: total cost ${Math.round(res.routing?.totalRoutingCost || 0).toLocaleString('en-US')} pts (live plan ${Math.round(I.snap.total_cost).toLocaleString('en-US')} pts).`);
      }
      I.index = 0;
      renderStepPanel();
    } catch (e) { toast(`Replay failed: ${e.message}`, 'error'); }
  }
}

function play() {
  if (I.index >= I.steps.length - 1) I.index = 0;
  if (I.tab !== 'steps') showTab('steps');
  I.timer = setInterval(() => {
    if (I.index >= I.steps.length - 1) { stop(); drawGraph(); return; }
    I.index += 1;
    renderStepPanel();
  }, 1400);
}
function stop() {
  if (I.timer) clearInterval(I.timer);
  I.timer = null;
}
