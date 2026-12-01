/**
 * Right sidebar.
 *  Live mode   : how the active algorithm decides + a decision trace (one line per meaningful tick).
 *  Frozen mode : everything about one instant, in four tabs:
 *                Decision · Algorithm steps · Route costs · Terms
 */

import { REGIONS, SERVERS, ORIGIN, CAPACITY, ORIGIN_CAPACITY, BAND_COSTS, MCMF, esc, fmt, fmt2, mmss, bandOf } from './format.js';

// ------------------------------------------------------------------ algorithm card
const ALGOS = {
  'Min-Cost Max-Flow': {
    tag: 'Optimal',
    text: 'Treats the CDN as a flow network and finds the cheapest way to deliver all traffic at once, respecting every capacity.',
    steps: [
      'Build the network: S → regions → servers → T (+ Origin fallback).',
      'Dijkstra finds the cheapest S → T path (reduced costs, Johnson potentials).',
      'Push the bottleneck amount of traffic along it; reverse edges allow undo.',
      'Repeat until all demand is routed → minimum total cost.',
      'Keep current routes unless the new plan is > 3 % cheaper (stability rule).',
    ],
  },
  'Greedy Cost': {
    tag: 'Baseline',
    text: 'Gives each region its cheapest link first, one region after another, and never revisits a choice.',
    steps: ['Take regions in a fixed order.', 'Fill the cheapest link that still has room.', 'Overflow to the next cheapest, finally Origin.'],
  },
  'Nearest Server': {
    tag: 'Baseline',
    text: 'Sends each region to the lowest-latency server with room. Ignores bandwidth price, cache misses and load.',
    steps: ['Sort servers by latency for each region.', 'Fill the nearest one with room.', 'Overflow to the next nearest, finally Origin.'],
  },
  'Round Robin': {
    tag: 'Baseline',
    text: "Spreads each region's traffic evenly over all healthy servers, regardless of distance or cost.",
    steps: ['Split demand equally across healthy servers.', 'Respect capacity; overflow to Origin.'],
  },
  'Edmonds-Karp': {
    tag: 'Max-flow only',
    text: 'Finds the maximum flow with BFS shortest (fewest-edge) augmenting paths. It proves how much can be delivered but ignores cost.',
    steps: ['BFS for the path with fewest edges.', 'Push the bottleneck.', 'Repeat until no path remains (= min cut).'],
  },
};

export function renderAlgoCard(strategy) {
  const a = ALGOS[strategy] || ALGOS[MCMF];
  document.getElementById('algoCard').innerHTML = `
    <div style="display:flex;align-items:center;gap:8px">
      <span class="name">${esc(strategy)}</span>
      <span class="chip ${a.tag === 'Optimal' ? 'chip-accent' : ''}" style="margin-left:auto">${a.tag}</span>
    </div>
    <p>${a.text}</p>
    <ol class="algo-steps">${a.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>`;
}

// ------------------------------------------------------------------ decision feed
export function feedKind(item) {
  const head = item.headline || '';
  if (/failed/i.test(head) && item.action !== 'HOLD') return 'FAIL';
  if (item.action === 'HOLD') return 'HOLD';
  return 'REROUTE';
}

/** items: [{tick, sim_time_sec, action, headline}] newest last. Consecutive HOLDs collapse to one line. */
export function renderFeed(items, onPick) {
  const ul = document.getElementById('feed');
  const rows = [];
  for (const it of items) {
    const last = rows[rows.length - 1];
    if (it.action === 'HOLD' && last && last.action === 'HOLD') {
      last.count += 1; last.tick = it.tick; last.sim_time_sec = it.sim_time_sec;
    } else {
      rows.push({ ...it, count: 1 });
    }
  }
  const view = rows.slice(-14).reverse();
  ul.innerHTML = view.map(r => {
    const kind = feedKind(r);
    const text = r.action === 'HOLD'
      ? `Routes kept${r.count > 1 ? ` for ${r.count} ticks` : ''} - only small traffic changes`
      : r.headline;
    return `<li data-tick="${r.tick}" data-kind="${kind}" tabindex="0" role="button" aria-label="Inspect tick ${r.tick}">
      <span class="feed-time">${mmss(r.sim_time_sec)}</span><span class="feed-rail"></span>
      <span class="feed-body">${esc(text)}</span></li>`;
  }).join('') || '<li><span></span><span></span><span class="feed-body">No decisions yet.</span></li>';
  ul.querySelectorAll('li[data-tick]').forEach(li => {
    const go = () => onPick(+li.dataset.tick);
    li.addEventListener('click', go);
    li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
}

// ------------------------------------------------------------------ frozen: header
export const ACTION_LABEL = { INITIAL_PLAN: 'Initial plan', HOLD: 'Routes kept', REROUTE: 'Rerouted', REOPTIMIZED: 'Re-optimised' };

export function renderInspectHeader(snap) {
  const a = snap.decision?.action;
  document.getElementById('inspTitle').textContent = `Tick #${snap.tick} · ${mmss(snap.sim_time_sec)}`;
  document.getElementById('inspMeta').innerHTML = `
    <span class="chip chip-warn"><span class="chip-dot"></span>Frozen instant</span>
    <span class="chip ${a === 'REROUTE' ? 'chip-accent' : ''}">${esc(ACTION_LABEL[a] || a)}</span>
    <span class="chip">${esc(snap.strategy)}</span>
    <span class="chip">${esc(snap.scenario?.title || '')} · ${esc(snap.scenario?.phase || '')}</span>
    <span class="chip ${snap.trace_consistent === false ? 'chip-bad' : 'chip-accent'}">${snap.trace_consistent === false ? '✗ trace mismatch' : '✓ trace verified'}</span>`;
  document.getElementById('inspHeadline').textContent = snap.explanation?.headline || '';
}

// ------------------------------------------------------------------ frozen: decision tab
export function renderDecision(snap, checks = []) {
  const e = snap.explanation || {};
  const d = snap.decision || {};
  const list = (items) => `<ul>${(items || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;
  const q = (n, title, items) => `<div class="q"><div class="q-title"><span class="q-num">${n}</span><span class="h3">${title}</span></div>${list(items)}</div>`;
  const hc = d.hold_check;
  const failed = snap.failed_servers || [];
  const cong = snap.congested_links || [];
  const cache = snap.cache_hit_ratio === null || snap.cache_hit_ratio === undefined ? 'normal per-link values' : `${Math.round(snap.cache_hit_ratio * 100)} % on all links`;

  document.getElementById('panelDecision').innerHTML = `
    <div class="note" style="margin-bottom:16px"><b>${esc(snap.scenario?.title || '')}</b> - ${esc(snap.scenario?.narration || '')}</div>
    ${q(1, 'What changed?', e.changes)}
    ${q(2, 'What did the router do?', e.actions)}
    ${q(3, 'Why?', e.reasons && e.reasons.length ? e.reasons : ['No route change was needed.'])}
    ${q(4, 'Result', e.results)}
    ${hc ? `<div class="note ${hc.kept ? '' : 'accent'}" style="margin-bottom:14px">
      <b>Route-stability check.</b> Keep current routes: <span class="mono">${fmt(hc.held_cost)}</span> pts ·
      best possible plan: <span class="mono">${fmt(hc.optimal_cost)}</span> pts · gap <b>${hc.gap_pct.toFixed(2)} %</b>
      (threshold ${hc.threshold_pct} %) → ${hc.kept ? 'routes kept, only volumes change.' : 'switch to the better routes.'}</div>`
      : `<div class="note" style="margin-bottom:14px"><b>Full re-optimisation.</b> ${d.action === 'INITIAL_PLAN' ? 'First plan of the run.' : 'A server, link or the algorithm changed, so MCMF was run on the whole network from scratch.'}</div>`}
    <div class="label" style="margin:18px 0 8px">Correctness checks for this instant</div>
    <ul class="checks">${checks.map(c => `<li class="check" data-ok="${c.ok}"><span>${esc(c.text)}<small>${esc(c.detail)}</small></span></li>`).join('')}</ul>
    <div class="label" style="margin:18px 0 8px">Network state at this instant</div>
    <table class="mini-table">
      <tbody>
        ${REGIONS.map(r => `<tr><td>${r} demand</td><td>${fmt(snap.demands?.[r])} req/s</td></tr>`).join('')}
        <tr><td>Failed servers</td><td>${failed.length ? esc(failed.join(', ')) : 'none'}</td></tr>
        <tr><td>Congested links</td><td>${cong.length ? cong.map(c => `${esc(c.region)} → ${esc(c.server)} +${c.delay_ms} ms`).join('<br>') : 'none'}</td></tr>
        <tr><td>Cache hit ratio</td><td>${cache}</td></tr>
      </tbody>
    </table>`;
}

// ------------------------------------------------------------------ frozen: algorithm steps tab
function stepListHtml(steps, index) {
  return `<ol class="step-list" id="stepList">
      ${steps.map((st, i) => `<li data-i="${i}" ${i === index ? 'aria-current="true"' : ''}>
        <span class="sn">#${i + 1}</span>
        <span><span class="phase ${esc(st.raw.phase)}">${esc(st.raw.phase.replace(/_/g, ' '))}</span>${esc(st.summary)}</span>
        <span class="sv">${st.raw.cumulativeFlow ? fmt(st.raw.cumulativeFlow) : ''}</span></li>`).join('')}
    </ol>`;
}

export function renderSteps(container, model, onSelect) {
  const { steps, index, replayStrategy, liveStrategy } = model;
  const replay = `
    <div class="field" style="margin-bottom:12px; width:100%">
      <span class="label">Run this instant with</span>
      <select class="select" id="replaySelect" style="flex:1">
        ${Object.keys(ALGOS).map(a => `<option ${a === (replayStrategy || liveStrategy) ? 'selected' : ''}>${a}</option>`).join('')}
      </select>
    </div>
    ${replayStrategy && replayStrategy !== liveStrategy ? `<div class="note" style="margin-bottom:12px">Showing a <b>replay with ${esc(replayStrategy)}</b> on this instant (the live router used ${esc(liveStrategy)}).</div>` : ''}`;
  if (!steps.length) { container.innerHTML = replay + '<p class="side-hint">No trace available for this tick.</p>'; return; }

  let detail;
  if (index < 0) {
    detail = `<div class="note accent">The graph shows the <b>final plan</b> of this tick. Press <b>▶ Play</b> or <b>Next ›</b> under the graph,
      press <b>→</b>, or click a step to watch the algorithm build it.</div>`;
  } else {
    const ex = steps[index].explain;
    detail = `<div class="step-detail">
      <h4>Step ${index + 1}: ${ex.title}</h4>
      <div class="explain">
        <div><span class="label">What is happening</span><p>${ex.what}</p></div>
        <div><span class="label">Why is it needed</span><p>${ex.why}</p></div>
        <div><span class="label">Result</span><div style="font-size:13px;color:var(--text-2)">${ex.result}</div></div>
        <div><span class="label">What happens next</span><p>${ex.next}</p></div>
      </div>
    </div>`;
  }
  container.innerHTML = replay + detail + '<div class="label" style="margin:16px 0 8px">All steps</div>' + stepListHtml(steps, index);
  container.querySelectorAll('#stepList li').forEach(li => li.addEventListener('click', () => onSelect(+li.dataset.i)));
  container.querySelector('#replaySelect').addEventListener('change', (e) => onSelect({ replay: e.target.value }));
  const cur = container.querySelector('#stepList li[aria-current="true"]');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------ frozen: route costs tab
export function renderCosts(snap, region, onRegion) {
  const cands = (snap.candidates_by_region || {})[region] || [];
  const loads = snap.serverLoads || {};
  const sorted = [...cands].sort((a, b) => (a.cost_formula?.unit_cost ?? 0) - (b.cost_formula?.unit_cost ?? 0));
  const statusChip = (c) => {
    if (!c.server_healthy) return '<span class="chip chip-bad">Failed</span>';
    if (c.flow_allocated >= 1) return `<span class="chip chip-accent">Used · ${fmt(c.flow_allocated)}</span>`;
    if (c.is_origin) return '<span class="chip">Fallback</span>';
    return '<span class="chip">Not used</span>';
  };
  document.getElementById('panelCosts').innerHTML = `
    <div class="region-tabs" role="group" aria-label="Region">
      ${REGIONS.map(r => `<button data-r="${r}" aria-pressed="${r === region}">${r}</button>`).join('')}
    </div>
    <p class="side-hint" style="margin-bottom:12px">Cost of sending <b>one request</b> from ${esc(region)} (${fmt(snap.demands?.[region])} req/s) to each
      destination at this instant: <span class="mono">C = 1.0 × latency + 1.5 × bandwidth price + (1 − hit ratio) × 20</span>.</p>
    ${sorted.map(c => `<div class="cand" data-used="${c.flow_allocated >= 1}">
      <div class="cand-top"><span class="name">${esc(c.server)}</span>${statusChip(c)}<span class="cost">${fmt2(c.cost_formula?.unit_cost)} pts</span></div>
      <div class="formula">${esc(c.cost_formula?.formula_string || '')}</div>
      <div class="why">${c.server_healthy ? esc(c.is_origin ? 'Used only when no edge capacity is left.' : `Latency ${c.link_effective_latency_ms} ms${c.link_congestion_ms ? ` (incl. +${c.link_congestion_ms} ms congestion)` : ''} · link ${fmt(c.link_bandwidth_capacity)} req/s`) : 'Server offline: capacity 0.'}</div>
    </div>`).join('')}
    <div class="label" style="margin:18px 0 8px">Server load bands (added on top of link cost)</div>
    <table class="mini-table"><thead><tr><th>Server</th><th>Load</th><th>Band</th><th>Next request +</th></tr></thead><tbody>
      ${SERVERS.map(s => {
        const failed = (snap.failed_servers || []).includes(s);
        const b = bandOf(loads[s] || 0, CAPACITY[s]);
        return `<tr><td>${s}</td><td>${failed ? 'failed' : `${fmt(loads[s])} / ${fmt(CAPACITY[s])}`}</td><td>${failed ? '-' : b + 1}</td><td>${failed ? '-' : BAND_COSTS[b]}</td></tr>`;
      }).join('')}
    </tbody></table>
    <p class="side-hint" style="margin-top:8px">Bands: 0-25 % +0, 25-50 % +6, 50-75 % +15, 75-100 % +60 per request. The busier a server, the more the next request costs, so MCMF spreads load.</p>`;
  document.querySelectorAll('#panelCosts [data-r]').forEach(b => b.addEventListener('click', () => onRegion(b.dataset.r)));
}

// ------------------------------------------------------------------ frozen: terms tab
export function renderTerms(snap, steps) {
  const mainRegion = REGIONS.find(r => (snap.region_routes?.[r] || []).length) || 'Pune';
  const top = (snap.candidates_by_region?.[mainRegion] || []).find(c => c.flow_allocated >= 1);
  const firstAug = steps.find(s => s.raw.phase === 'FLOW_AUGMENT')?.raw;
  const undoStep = steps.find(s => s.state.undo && s.state.undo.size && s.raw.phase === 'FLOW_AUGMENT')?.raw;
  const pot = steps.find(s => s.raw.phase === 'POTENTIAL_UPDATE' && (s.raw.potentialShifts || []).some(p => p.changed))?.raw;
  const potEx = pot ? pot.potentialShifts.find(p => p.changed) : null;
  const hc = snap.decision?.hold_check;
  const origin = snap.routing?.originTrafficRouted || 0;
  const unserved = snap.routing?.unservedTraffic || 0;
  const eg = (t) => (t ? `<span class="eg">${t}</span>` : '');

  document.getElementById('panelTerms').innerHTML = `<dl class="terms">
    <dt>Flow network</dt>
    <dd>A graph where each edge has a capacity and a cost per unit of flow. Here one unit of flow = one request per second, going from
      <b>Source S</b> (all users) through a region and a server to <b>Sink T</b> (served).
      ${eg(`This instant: ${fmt(snap.total_demand)} req/s must go from S to T.`)}</dd>

    <dt>Capacity</dt>
    <dd>The most traffic an edge can carry: a region's demand (S → region), a link's bandwidth (region → server) or a server's
      capacity (server → T). A failed server's edges have capacity 0.</dd>

    <dt>Routing cost</dt>
    <dd>What it costs to serve one request over a route: <span class="mono">1.0 × latency + 1.5 × bandwidth price + (1 − cache hit ratio) × 20</span>,
      plus the server's load-band cost. ${eg(top ? `${esc(mainRegion)} → ${esc(top.server)}: ${esc(top.cost_formula?.formula_string || '')}` : '')}</dd>

    <dt>Load bands (convex cost)</dt>
    <dd>Each server's capacity is split into 4 equal parts costing 0, 6, 15 and 60 per request. A request that pushes a server past 75 %
      costs much more, so MCMF prefers to spread load before a server becomes hot.</dd>

    <dt>Origin fallback</dt>
    <dd>The central server: 177.5 per request (100 ms, always a cache miss, plus origin compute), so it is used only when edge links or
      servers are full. Its capacity is finite (${fmt(ORIGIN_CAPACITY)} req/s). ${eg(origin >= 1 ? `This instant: ${fmt(origin)} of ${fmt(ORIGIN_CAPACITY)} req/s go to Origin.` : 'This instant: not needed.')}</dd>

    <dt>Maximum flow & unserved traffic</dt>
    <dd>The most traffic the network can carry from S to T at once. It equals the capacity of the smallest cut that separates S from T
      (<b>max-flow = min-cut</b>). If demand is larger, MCMF still delivers exactly this maximum - and the cheapest way to do so - and the rest is unserved.
      ${eg(unserved >= 1 ? `This instant: max flow ${fmt(snap.routing?.totalTrafficRouted)} req/s < demand ${fmt(snap.total_demand)} → ${fmt(unserved)} unserved.` : `This instant: all ${fmt(snap.total_demand)} req/s fit, so max flow = demand.`)}</dd>

    <dt>Min-Cost Max-Flow (MCMF)</dt>
    <dd>Find a flow that delivers as much as possible (all demand) with the smallest total cost.
      ${eg(`This instant: ${fmt(snap.routing?.totalTrafficRouted)} of ${fmt(snap.total_demand)} req/s at ${fmt(snap.total_cost)} pts.`)}</dd>

    <dt>Successive Shortest Path (SSP)</dt>
    <dd>The MCMF method used: repeatedly find the cheapest S → T path in the residual graph and push flow along it until no demand is left.
      ${eg(`This instant: ${steps.filter(s => s.raw.phase === 'FLOW_AUGMENT').length} augmenting paths.`)}</dd>

    <dt>Residual graph</dt>
    <dd>The network as it looks after some flow has been sent: each edge shows how much room is left, and each used edge gets a
      <b>reverse edge</b> that allows sending flow back.</dd>

    <dt>Reverse edge (undo)</dt>
    <dd>Has capacity equal to the flow already sent and cost −c. Using it means "move some traffic off an earlier choice". This is why MCMF
      can fix earlier decisions and greedy methods cannot.
      ${eg(undoStep ? `This instant: step ${steps.findIndex(s => s.raw === undoStep) + 1} moves ${fmt(undoStep.bottleneckFlow)} req/s back along a reverse edge (amber on the graph).` : '')}</dd>

    <dt>Augmenting path & bottleneck</dt>
    <dd>An S → T path with room on every edge. The bottleneck is the smallest room on it - that is how much flow can be pushed.
      ${eg(firstAug ? `First path: ${fmt(firstAug.bottleneckFlow)} req/s at ${fmt2(firstAug.pathCost)} pts each.` : '')}</dd>

    <dt>Dijkstra's algorithm</dt>
    <dd>Finds the cheapest path from S to every node with a priority queue, O(E log V). It needs non-negative edge costs.</dd>

    <dt>Reduced cost & Johnson potentials</dt>
    <dd>Each node gets a potential π(v). Dijkstra uses <span class="mono">c'(u,v) = c(u,v) + π(u) − π(v)</span>, which is never negative even on reverse
      edges. After each search, π(v) += d(v). The cheapest path stays the same, only the numbers shift.
      ${eg(potEx ? `e.g. ${esc(potEx.nodeName)}: π ${fmt2(potEx.prevPotential / 100)} → ${fmt2(potEx.newPotential / 100)}` : '')}</dd>

    <dt>Route-stability rule</dt>
    <dd>Each tick the engine also solves "keep the current routes". If that costs at most 3 % more than the best plan, routes are kept and only
      volumes change, which avoids flapping on small traffic changes. Failures, recoveries and congestion changes always re-optimise.
      ${eg(hc ? `This instant: gap ${hc.gap_pct.toFixed(2)} % → ${hc.kept ? 'kept' : 'switched'}.` : 'This instant: a hard change forced full re-optimisation.')}</dd>

    <dt>Complexity</dt>
    <dd>SSP runs one Dijkstra per augmenting path: O(F · E log V), F = number of augmentations.
      ${eg(`This instant: solved in ${snap.routing?.executionTimeMicroseconds ?? '-'} μs.`)}</dd>
  </dl>`;
}
