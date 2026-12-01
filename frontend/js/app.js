/**
 * Adaptive CDN Router - app shell.
 *
 * Pages (hash routes, so Back/Forward work):
 *   #/live              live network, controls, KPIs, decision trace (default)
 *   #/inspect[/<tick>]  full step-by-step explanation of one frozen tick
 *   #/compare[/<tick>]  all algorithms on the same tick
 *
 * Also owns the WebSocket (one LIVE_TICK per simulation tick) and the health indicators in the top bar.
 */

import { ApiService } from './api.js';
import { FlowGraph, liveState } from './graph.js';
import { sparkline } from './charts.js';
import { Compare } from './compare.js';
import { Inspector } from './inspect.js';
import { computeChecks, renderChecks } from './checks.js';
import { renderAlgoCard, renderFeed, ACTION_LABEL } from './sidebar.js';
import { REGIONS, SERVERS, ORIGIN_CAPACITY, esc, fmt, fmt2, mmss, toast, $, $$ } from './format.js';

const S = {
  ws: null, wsOpen: false, engineOk: null,
  status: 'stopped', speed: 1, strategy: 'Min-Cost Max-Flow', scenarioKey: null,
  latest: null, lastTickAt: 0,
  series: [], feed: [], page: 'live',
};
let graph;

// ===================================================================== boot
document.addEventListener('DOMContentLoaded', async () => {
  graph = new FlowGraph($('#graphLive'));
  Compare.init();
  Inspector.init();
  bindLiveControls();
  renderAlgoCard(S.strategy);
  setPlayButton();
  window.addEventListener('hashchange', route);
  route();
  setInterval(updateFreshness, 500);
  checkEngine();
  setInterval(checkEngine, 15000);
  try {
    const scen = await ApiService.getScenarios();
    $('#scenarioSelect').innerHTML = scen.map(s => `<option value="${esc(s.key)}" title="${esc(s.summary)}">${esc(s.title)}</option>`).join('');
    if (S.scenarioKey) $('#scenarioSelect').value = S.scenarioKey;
  } catch (e) { toast('Could not load scenarios - is the backend running?', 'error'); }
  try {
    const hist = await ApiService.getInspectorHistory();
    S.feed = hist.map(h => ({ tick: h.tick, sim_time_sec: h.sim_time_sec, action: h.action, headline: h.headline }));
    renderFeed(S.feed, inspectTick);
  } catch (e) { /* empty history is fine */ }
  connect();
});

// ===================================================================== routing
function route() {
  const [, page = 'live', arg] = (location.hash || '#/live').split('/');
  const name = ['live', 'inspect', 'compare'].includes(page) ? page : 'live';
  const tick = arg !== undefined && arg !== '' ? +arg : null;
  if (S.page === 'inspect' && name !== 'inspect') Inspector.leave();
  S.page = name;
  $$('.page').forEach(p => p.classList.toggle('active', p.id === `page-${name}`));
  $$('.tabs-top [data-page]').forEach(a => {
    if (a.dataset.page === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  if (name === 'inspect') Inspector.open(tick, S.status === 'running' ? null : S.latest?.tick ?? null);
  if (name === 'compare') Compare.open(tick);
}

/** Pause (if running) and open the inspector on a tick. */
function inspectTick(tick) {
  if (S.status === 'running') send('pause');
  location.hash = `#/inspect/${tick}`;
}

// ===================================================================== websocket + health
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws/live`);
  S.ws = ws;
  ws.onopen = () => { S.wsOpen = true; setHealth('#hWs', true, 'Stream'); };
  ws.onclose = () => { S.wsOpen = false; setHealth('#hWs', false, 'Stream offline'); setTimeout(connect, 2500); };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'LIVE_TICK') onTick(msg.data);
    else if (msg.type === 'STATUS_CHANGE') { onStatus(msg.data || { status: msg.status }); if (msg.note) toast(`${msg.note} - open the inspector to see why.`, 'warn'); }
    else if (msg.type === 'CONFIG_CHANGE') onStatus(msg.data);
    else if (msg.type === 'INIT_STATE' || msg.type === 'RESET_STATE') {
      if (msg.type === 'RESET_STATE') { S.series = []; S.feed = []; renderFeed(S.feed, inspectTick); }
      onStatus(msg.data?.status);
      if (msg.data?.latest) onTick(msg.data.latest);
    }
  };
}

function send(action, extra = {}) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) { S.ws.send(JSON.stringify({ action, ...extra })); return true; }
  toast('Not connected to the backend - is the server running?', 'error');
  return false;
}

function setHealth(sel, ok, text) {
  const el = $(sel);
  el.dataset.ok = ok;
  if (text !== undefined) el.childNodes[1].textContent = text;   // [0] is the status dot
}

async function checkEngine() {
  try {
    const h = await ApiService.getHealth();
    S.engineOk = !!h.available;
    setHealth('#hEngine', S.engineOk, S.engineOk ? 'C++ engine' : 'C++ engine missing');
    $('#hEngine').title = `C++ routing engine: ${h.executable}`;
  } catch (e) {
    S.engineOk = false;
    setHealth('#hEngine', false, 'Backend offline');
  }
}

function updateFreshness() {
  const el = $('#hFresh');
  const txt = $('#hFreshText');
  if (!S.lastTickAt) { el.dataset.ok = 'false'; txt.textContent = 'no data'; return; }
  const age = (Date.now() - S.lastTickAt) / 1000;
  if (S.status !== 'running') {
    el.dataset.ok = 'warn';
    txt.textContent = S.status === 'paused' ? 'paused' : 'stopped';
    return;
  }
  const expected = 1 / (S.speed || 1);
  el.dataset.ok = age < expected * 3 + 0.5 ? 'true' : 'false';
  txt.textContent = age < 1 ? 'live · updated now' : `updated ${age.toFixed(1)} s ago`;
}

// ===================================================================== incoming data
function onTick(d) {
  S.latest = d;
  S.lastTickAt = Date.now();
  const r = d.routing || {};
  if (!S.series.length || S.series[S.series.length - 1].tick < d.tick) {
    S.series.push({
      tick: d.tick, demand: d.total_demand, edge: r.edgeTrafficRouted || 0, origin: r.originTrafficRouted || 0,
      latency: r.averageLatencyMs || 0, cost: r.totalRoutingCost || 0, online: SERVERS.length - (d.failed_servers || []).length,
    });
    if (S.series.length > 60) S.series.shift();
  }
  if (!S.feed.length || S.feed[S.feed.length - 1].tick < d.tick) {
    S.feed.push({ tick: d.tick, sim_time_sec: d.sim_time_sec, action: d.decision?.action, headline: d.explanation?.headline });
    if (S.feed.length > 300) S.feed.shift();
    renderFeed(S.feed, inspectTick);
  }
  onStatus({ status: d.status, strategy: d.strategy, mode: d.mode, speed: d.speed, auto_pause: d.auto_pause, scenario: d.scenario });
  $('#clock').textContent = `${mmss(d.sim_time_sec)} · tick #${d.tick}`;
  renderLive(d);
}

function onStatus(st) {
  if (!st) return;
  if (st.status && st.status !== S.status) {
    S.status = st.status;
    setPlayButton();
    renderPaused();
    updateFreshness();
  }
  if (st.speed) { S.speed = +st.speed; $('#speedSelect').value = Number(st.speed).toFixed(1); }
  if (st.strategy) {
    $('#strategySelect').value = st.strategy;
    if (st.strategy !== S.strategy) { S.strategy = st.strategy; renderAlgoCard(S.strategy); }
  }
  if (st.mode) $('#modeSelect').value = st.mode;
  if (st.auto_pause !== undefined) $('#autoPause').checked = !!st.auto_pause;
  if (st.scenario?.key && st.scenario.key !== S.scenarioKey) { S.scenarioKey = st.scenario.key; $('#scenarioSelect').value = st.scenario.key; }
}

// ===================================================================== live page rendering
function renderLive(t) {
  const r = t.routing || {};
  const sc = t.scenario || {};
  $('#phaseChip').textContent = sc.phase || '--';
  $('#narration').textContent = sc.narration || '';
  $('#scenarioProgress').style.width = sc.duration ? `${Math.min(100, ((sc.tick + 1) / sc.duration) * 100)}%` : '100%';
  $('#headline').textContent = t.explanation?.headline || '';
  const delta = Math.round(t.cost_delta || 0);
  $('#costDelta').textContent = `${delta > 0 ? '+' : ''}${delta.toLocaleString('en-US')} pts`;
  $('#solveTime').textContent = `${r.executionTimeMicroseconds ?? '--'} μs`;
  $('#tableTick').textContent = `tick #${t.tick}`;
  $('#graphModeLive').innerHTML = `<span>live · tick #${t.tick}</span>`;
  graph.update(liveState(t));
  renderKpis(t);
  renderTable(t);
  renderChecks($('#liveChecks'), computeChecks(t));
  $('#checksTick').textContent = `tick #${t.tick}`;
  renderActiveEvents(t);
  renderPaused();
}

function renderPaused() {
  const t = S.latest;
  const paused = S.status !== 'running';
  $('#hero').dataset.state = paused ? 'paused' : 'running';
  $('#heroStateText').textContent = S.status === 'running' ? 'RUNNING' : S.status === 'paused' ? `PAUSED AT TICK #${t?.tick ?? '-'}` : 'STOPPED';
  const card = $('#pausedCard');
  card.hidden = !(S.status === 'paused' && t);
  if (card.hidden) return;
  $('#pausedTitle').textContent = `Tick #${t.tick} · ${mmss(t.sim_time_sec)}`;
  $('#pausedHeadline').textContent = t.explanation?.headline || '';
  const e = t.explanation || {};
  const first = (a) => (a && a[0] ? esc(a[0]) : '-');
  $('#pausedSummary').innerHTML = `
    <li><b>Decision:</b> ${esc(ACTION_LABEL[t.decision?.action] || t.decision?.action || '')}</li>
    <li><b>Changed:</b> ${first(e.changes)}</li>
    <li><b>Router did:</b> ${first(e.actions)}</li>`;
  $('#btnOpenInspector').setAttribute('href', `#/inspect/${t.tick}`);
}

function renderActiveEvents(t) {
  const items = [];
  (t.failed_servers || []).forEach(s => items.push(`${s} down`));
  (t.congested_links || []).forEach(c => items.push(`${c.region} → ${c.server} +${c.delay_ms} ms`));
  $('#activeEvents').textContent = items.length ? `Active now: ${items.join(' · ')}` : 'No failures or congestion right now.';
}

function renderKpis(t) {
  const r = t.routing || {};
  const upto = S.series.filter(p => p.tick <= t.tick);
  const prev = upto.length > 1 ? upto[upto.length - 2] : null;
  const failed = t.failed_servers || [];
  const set = (id, value, sub, key, color, format, alert = false) => {
    const box = document.getElementById(id);
    box.querySelector('.kpi-value').innerHTML = value;
    box.querySelector('.kpi-sub').innerHTML = sub;
    box.dataset.alert = alert;
    sparkline(box.querySelector('.spark'), upto.map(p => ({ t: p.tick, v: p[key] })), { color, format });
  };
  const delta = (a, b, unit, d = 0) => {
    if (b === null || b === undefined) return '';
    const x = a - b;
    if (Math.abs(x) < (d ? 0.005 : 0.5)) return 'no change';
    const mag = d ? Math.abs(x).toFixed(d) : Math.round(Math.abs(x)).toLocaleString('en-US');
    return `<span class="${x > 0 ? 'up' : 'down'}">${x > 0 ? '▲' : '▼'} ${mag}${unit}</span> vs last tick`;
  };
  const demand = t.total_demand || 0;
  const edge = r.edgeTrafficRouted || 0;
  const origin = r.originTrafficRouted || 0;
  const unserved = r.unservedTraffic || 0;
  set('kpi-demand', `${fmt(demand)}<small>req/s</small>`,
    unserved >= 1 ? `<span style="color:var(--bad)">● ${fmt(unserved)} unserved · max flow reached</span>` : '5 regions · all served',
    'demand', '#4a86f7', v => `${fmt(v)} req/s`, unserved >= 1);
  set('kpi-edge', `${fmt(edge)}<small>req/s</small>`, `${demand ? ((edge / demand) * 100).toFixed(1) : 0}% of demand`, 'edge', '#14b39b', v => `${fmt(v)} req/s`);
  set('kpi-origin', `${fmt(origin)}<small>/ ${fmt(ORIGIN_CAPACITY)}</small>`,
    origin >= ORIGIN_CAPACITY - 1 ? '<span style="color:var(--bad)">● Origin full</span>' : origin >= 1 ? 'edge capacity exhausted' : 'not needed',
    'origin', '#b778e8', v => `${fmt(v)} req/s`, origin >= 1);
  set('kpi-latency', `${fmt2(r.averageLatencyMs)}<small>ms</small>`, delta(r.averageLatencyMs || 0, prev?.latency, ' ms', 2), 'latency', '#2fe0c8', v => `${fmt2(v)} ms`);
  set('kpi-cost', `${fmt(r.totalRoutingCost)}<small>pts</small>`, delta(r.totalRoutingCost || 0, prev?.cost, ' pts'), 'cost', '#2fe0c8', v => `${fmt(v)} pts`);
  set('kpi-servers', `${SERVERS.length - failed.length}<small>/ ${SERVERS.length}</small>`, failed.length ? `<span style="color:var(--bad)">● ${esc(failed.join(', '))} down</span>` : 'all healthy', 'online', '#14b39b', v => `${v} online`, failed.length > 0);
}

function renderTable(t) {
  const routes = t.region_routes || {};
  $('#routeTable').innerHTML = REGIONS.map(r => {
    const rows = routes[r] || [];
    return `<tr>
      <td><b>${r}</b></td>
      <td class="num">${fmt(t.demands?.[r])}</td>
      <td>${rows.map(x => `<span class="route-pill ${x.is_origin ? 'origin' : ''}" title="link cost ${fmt2(x.link_unit_cost)} pts/req · ${x.latency_ms} ms">
          <i></i>${esc(x.server.replace(' Server', ''))}<b>${fmt(x.flow)}</b><span style="color:var(--muted)">${x.share_pct.toFixed(0)}%</span></span>`).join('') || '<span style="color:var(--muted)">-</span>'}</td>
      <td class="num">${fmt2(t.regional_latency?.[r])} ms</td>
    </tr>`;
  }).join('');
}

// ===================================================================== live controls
function setPlayButton() {
  const running = S.status === 'running';
  $('#playText').textContent = running ? 'Pause' : S.status === 'paused' ? 'Resume' : 'Start';
  $('#playIcon').innerHTML = running
    ? '<rect x="3" y="2.5" width="3.5" height="11" fill="currentColor"/><rect x="9.5" y="2.5" width="3.5" height="11" fill="currentColor"/>'
    : '<path d="M3.5 2.5v11l10-5.5z" fill="currentColor"/>';
  $('#btnPlay').title = running ? 'Pause this instant (Space)' : 'Continue the simulation (Space)';
}

function startOrResume() {
  if (S.status === 'paused') send('resume');
  else if (S.status === 'stopped') send('start', { mode: $('#modeSelect').value, speed: +$('#speedSelect').value, strategy: $('#strategySelect').value });
}

function bindLiveControls() {
  $('#btnPlay').addEventListener('click', () => (S.status === 'running' ? send('pause') : startOrResume()));
  $('#btnResumeSide').addEventListener('click', startOrResume);
  $('#btnBackLive').addEventListener('click', () => { location.hash = '#/live'; startOrResume(); });
  $('#btnStep').addEventListener('click', async () => {
    try { await ApiService.liveStep(); } catch (e) { toast(`Next tick failed: ${e.message}`, 'error'); }
  });
  $('#btnInspect').addEventListener('click', () => {
    if (!S.latest) { toast('No tick yet - start the simulation first.', 'warn'); return; }
    inspectTick(S.latest.tick);
  });
  $('#btnReset').addEventListener('click', () => {
    // restart from tick 0 and keep running
    if (send('reset')) send('start', { mode: $('#modeSelect').value, speed: +$('#speedSelect').value, strategy: $('#strategySelect').value });
  });
  $('#speedSelect').addEventListener('change', e => send('set_speed', { speed: +e.target.value }));
  $('#strategySelect').addEventListener('change', e => {
    S.strategy = e.target.value;
    renderAlgoCard(S.strategy);
    send('set_strategy', { strategy: e.target.value });
  });
  $('#modeSelect').addEventListener('change', e => send('set_mode', { mode: e.target.value }));
  $('#autoPause').addEventListener('change', e => {
    send('set_auto_pause', { enabled: e.target.checked });
    toast(e.target.checked ? 'Auto-pause on: the simulation will stop on every reroute.' : 'Auto-pause off.');
  });
  $('#btnRunScenario').addEventListener('click', () => {
    const key = $('#scenarioSelect').value;
    S.scenarioKey = key;
    // start the scenario from its first tick and make sure the simulation is running
    if (send('set_scenario', { scenario: key })) {
      if (S.status === 'paused') send('resume');
      else if (S.status === 'stopped') send('start', { mode: 'normal', speed: +$('#speedSelect').value, strategy: $('#strategySelect').value });
      toast(`Scenario started: ${$('#scenarioSelect').selectedOptions[0]?.textContent || key}`);
    }
  });

  // events popover
  const pop = $('#eventsPopover'), btn = $('#btnEvents');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !pop.classList.contains('open');
    // open towards whichever side has room (the toolbar wraps on narrower screens)
    pop.classList.toggle('align-left', btn.getBoundingClientRect().right < 340);
    pop.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open);
  });
  document.addEventListener('click', (e) => { if (!pop.contains(e.target) && e.target !== btn) { pop.classList.remove('open'); btn.setAttribute('aria-expanded', false); } });
  pop.querySelectorAll('[data-ev]').forEach(b => b.addEventListener('click', async () => {
    const ev = b.dataset.ev;
    const target = ev.startsWith('server') ? $('#evServer').value : ev === 'clear_events' ? '' : $('#evRegion').value;
    const value = ev === 'traffic_spike' ? 2.0 : ev === 'congestion' ? 35 : 1;
    try {
      await ApiService.liveInject(ev, target, value);
      const label = { server_failure: `${target} failed`, server_recovery: `${target} recovered`, traffic_spike: `${target} demand ×2`, congestion: `${target} local link +35 ms`, clear_events: 'Injected events cleared' }[ev];
      toast(`Event applied: ${label}`);
    } catch (e) { toast(`Could not inject: ${e.message}`, 'error'); }
    pop.classList.remove('open');
  }));

  // keyboard: Space = pause / resume on the live page
  document.addEventListener('keydown', (e) => {
    if (S.page !== 'live') return;
    if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); $('#btnPlay').click(); }
  });
}
