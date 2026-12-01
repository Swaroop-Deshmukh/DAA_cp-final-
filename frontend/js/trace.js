/**
 * Replays the C++ engine's step-by-step trace for one frozen tick.
 *
 * For every step it produces:
 *   - the graph state at that moment (flow on every edge, the path chosen, reverse-edge "undo" use,
 *     Dijkstra distances or Johnson potentials as node tags)
 *   - a plain-language explanation answering: what happens, why it is needed, the result, what comes next
 *
 * All numbers come from the trace itself (costs in the trace are scaled x100; shown here in pts).
 */

import { REGIONS, SERVERS, ORIGIN, fmt, fmt2, esc } from './format.js';

const SCALE = 100;
const node = (n) => (n === 'Source (S)' ? 'S' : n === 'Sink (T)' ? 'T' : n);
const nice = (n) => (n === 'S' || n === 'Source (S)' ? 'S' : n === 'T' || n === 'Sink (T)' ? 'T' : n);

/** Map an engine edge label to {key, band} on our drawn graph. */
function labelToKey(label) {
  const base = label.replace(' [Residual]', '');
  let m;
  if ((m = base.match(/^Source -> (.+)$/))) return { key: `S|${m[1]}` };
  if ((m = base.match(/^(.+) -> Sink \[Band (\d)\]$/))) return { key: `${m[1]}|T`, band: +m[2] };
  if (base === 'Origin -> Sink') return { key: `${ORIGIN}|T` };
  if ((m = base.match(/^(.+) -> Origin \[Fallback\]$/))) return { key: `${m[1]}|${ORIGIN}` };
  if ((m = base.match(/^(.+) -> (.+)$/))) return { key: `${m[1]}|${m[2]}` };
  return { key: base };
}

/** Edge keys + undo set for a node path like [Source (S), Hyderabad, Pune Server, Mumbai, ...]. */
function pathToKeys(names) {
  const keys = [], undo = new Set();
  const n = (names || []).map(node);
  for (let i = 0; i + 1 < n.length; i++) {
    const [u, v] = [n[i], n[i + 1]];
    if (SERVERS.includes(u) && REGIONS.includes(v)) { const k = `${v}|${u}`; keys.push(k); undo.add(k); }
    else if (u === ORIGIN && REGIONS.includes(v)) { const k = `${v}|${ORIGIN}`; keys.push(k); undo.add(k); }
    else if (REGIONS.includes(u) && u !== v && v === 'S') { const k = `S|${u}`; keys.push(k); undo.add(k); }
    else keys.push(`${u}|${v}`);
  }
  return { keys, undo };
}

function parsePairs(str) {
  const out = {};
  for (const m of String(str || '').matchAll(/(\S[^=]*?)=(-?\d+)/g)) out[node(m[1].trim())] = +m[2];
  return out;
}

const pathText = (names) => (names || []).map(nice).join(' → ');

export function buildSteps(trace, ctx) {
  const steps = trace?.steps || [];
  const labelFlow = {};
  const caps = {}, costs = {};
  for (const e of trace?.initialEdges || []) {
    if (e.isReverse) continue;
    labelFlow[e.label] = e.flow || 0;
    const { key } = labelToKey(e.label);
    caps[key] = (caps[key] || 0) + e.capacity;
    costs[e.label] = e.unitCost;
  }
  const flowsNow = () => {
    const f = {};
    for (const [label, v] of Object.entries(labelFlow)) {
      const { key } = labelToKey(label);
      f[key] = (f[key] || 0) + v;
    }
    return f;
  };
  const demandTotal = Object.values(ctx.demands || {}).reduce((a, b) => a + b, 0);
  const totalFwdEdges = (trace?.initialEdges || []).filter(e => !e.isReverse).length;
  const isMcmf = (trace?.strategy || '').startsWith('Min-Cost');

  const out = [];
  steps.forEach((st, i) => {
    let path = [], undo = new Set(), tags = {};
    if (st.edgeUpdates?.length) {
      for (const u of st.edgeUpdates) {
        if (u.isReverse) continue;
        const residual = u.label.includes('[Residual]');
        const base = u.label.replace(' [Residual]', '');
        labelFlow[base] = residual ? -u.newFlow : u.newFlow;
      }
    }
    if (st.pathNodeNames?.length) ({ keys: path, undo } = pathToKeys(st.pathNodeNames));
    if (st.phase === 'PATH_SEARCH') {
      const d = parsePairs(st.details?.dijkstra_distances);
      for (const n of (st.pathNodeNames || []).map(node)) if (d[n] !== undefined) tags[n] = `d = ${fmt2(d[n] / SCALE)}`;
    }
    if (st.phase === 'POTENTIAL_UPDATE') {
      for (const p of st.potentialShifts || []) {
        if (p.changed) tags[node(p.nodeName)] = `π = ${fmt2(p.newPotential / SCALE)}`;
      }
      path = []; undo = new Set();
    }
    const state = {
      mode: 'step', flows: flowsNow(), caps, path, undo, tags,
      demands: ctx.demands, failed: ctx.failed, congestion: ctx.congestion,
    };
    const next = steps[i + 1];
    const explain = isMcmf ? explainMcmf(st, i, steps, { demandTotal, totalFwdEdges, ctx, costs, undo })
      : explainGeneric(st, next);
    out.push({ raw: st, state, explain, summary: summarize(st) });
  });
  return out;
}

function summarize(st) {
  switch (st.phase) {
    case 'GRAPH_INIT': return 'Build the flow network';
    case 'PATH_SEARCH': return pathText(st.pathNodeNames);
    case 'FLOW_AUGMENT': return `push ${fmt(st.bottleneckFlow)} req/s`;
    case 'POTENTIAL_UPDATE': return `${(st.potentialShifts || []).filter(p => p.changed).length} potentials updated`;
    case 'TERMINATION': return 'Stop: plan is final';
    default: return st.action || st.phase;
  }
}

function edgeRows(updates, costs, opts = {}) {
  const rows = (updates || []).filter(u => !u.isReverse).map(u => {
    const residual = u.label.includes('[Residual]');
    const base = u.label.replace(' [Residual]', '');
    const c = costs[base] !== undefined ? (residual ? -costs[base] : costs[base]) : null;
    const name = residual ? `${nice(u.fromName)} → ${nice(u.toName)} (undo)` : base.replace('Source', 'S').replace('-> Sink', '→ T').replace(' -> ', ' → ');
    const tight = u.newResidual <= 0.5;
    return `<tr class="${tight && opts.markBottleneck ? 'bottleneck' : ''}">
      <td>${esc(name)}</td>
      ${opts.cost ? `<td>${c === null ? '–' : fmt2(c)}</td>` : ''}
      ${opts.flow ? `<td>${fmt(residual ? -u.prevFlow : u.prevFlow)} → ${fmt(residual ? -u.newFlow : u.newFlow)}</td>` : ''}
      <td>${fmt(u.prevResidual)}${opts.flow ? ` → ${fmt(u.newResidual)}` : ''}</td>
    </tr>`;
  }).join('');
  return `<table class="mini-table"><thead><tr><th>Edge</th>${opts.cost ? '<th>Cost / req</th>' : ''}${opts.flow ? '<th>Flow</th>' : ''}<th>${opts.flow ? 'Room left' : 'Room left'}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function explainMcmf(st, i, steps, x) {
  const { demandTotal, totalFwdEdges, ctx, costs } = x;
  const D = fmt(demandTotal);
  switch (st.phase) {
    case 'GRAPH_INIT': {
      const failed = [...(ctx.failed || [])];
      const cong = Object.entries(ctx.congestion || {});
      return {
        title: 'Build the flow network for this instant',
        what: `The engine turns the CDN into a flow network with ${st.details?.total_nodes ?? 12} nodes and ${totalFwdEdges} edges.
          <b>S → region</b> edges carry each region's demand (cost 0). <b>Region → server</b> edges have capacity = link bandwidth and
          cost = link cost. Each <b>server → T</b> is split into 4 load bands (cost 0, 6, 15, 60 per request). <b>Region → Origin → T</b> is the expensive fallback.
          ${failed.length ? `<br>Failed: <b>${esc(failed.join(', '))}</b> - their edges get capacity 0.` : ''}
          ${cong.length ? `<br>Congested: ${cong.map(([k, v]) => `<b>${esc(k.replace('|', ' → '))}</b> +${v} ms`).join(', ')} - higher latency means higher edge cost.` : ''}`,
        why: 'Min-Cost Max-Flow works on a network: sending one unit of flow from S to T means serving one request, and the costs of the edges it passes through add up to the cost of serving it.',
        result: `${D} req/s must travel from S to T. Every flow starts at 0, and every node potential π(v) starts at 0 because all original edge costs are ≥ 0.`,
        next: 'Run Dijkstra from S to find the cheapest path to T.',
      };
    }
    case 'PATH_SEARCH': {
      const aug = steps[i + 1]?.phase === 'FLOW_AUGMENT' ? steps[i + 1] : null;
      const usesUndo = x.undo && x.undo.size > 0;
      const dist = +(st.details?.reduced_distance_sink || 0) / SCALE;
      return {
        title: `Find the cheapest path (search #${Math.ceil(i / 3)})`,
        what: `Dijkstra explores the residual graph from S using <b>reduced costs</b> c'(u,v) = c(u,v) + π(u) − π(v).
          It checked ${(st.relaxations || []).length} edges and found <b>${esc(pathText(st.pathNodeNames))}</b>.
          ${usesUndo ? '<br><b>This path walks backwards along a reverse edge</b> (amber on the graph): it will undo part of an earlier choice to make room.' : ''}`,
        why: 'Successive Shortest Path always grows the flow along the cheapest path still available. Repeating this until all demand is routed gives the minimum total cost. Reduced costs are never negative, so Dijkstra is correct even though reverse edges have negative cost.',
        result: aug
          ? `Real cost of this path: <b>${fmt2(aug.pathCost)} pts per request</b> (reduced distance ${fmt2(dist)}).${edgeRows(aug.edgeUpdates, costs, { cost: true })}`
          : `Reduced distance to T: ${fmt2(dist)}.`,
        next: aug ? `Push as much traffic as the narrowest edge allows: <b>${fmt(aug.bottleneckFlow)} req/s</b>.` : 'Augment flow along this path.',
      };
    }
    case 'FLOW_AUGMENT': {
      const b = st.bottleneckFlow;
      const fwd = (st.edgeUpdates || []).filter(u => !u.isReverse);
      const tight = fwd.find(u => u.newResidual <= 0.5);
      const remainingBefore = demandTotal - ((st.cumulativeFlow || 0) - b);
      const limitedByDemand = !tight || Math.abs(b - remainingBefore) < 0.5;
      const undoEdges = fwd.filter(u => u.label.includes('[Residual]'));
      const done = (st.cumulativeFlow || 0) >= demandTotal - 0.5;
      return {
        title: `Send ${fmt(b)} req/s along the path`,
        what: `Every edge on the path gets <b>+${fmt(b)}</b> flow and <b>−${fmt(b)}</b> remaining capacity; its reverse edge gains ${fmt(b)} capacity so this choice can be undone later.
          ${undoEdges.length ? `<br>Undo: <b>${undoEdges.map(u => `${esc(nice(u.toName))} → ${esc(nice(u.fromName))}`).join(', ')}</b> loses ${fmt(b)} req/s. Those requests are re-sent through the rest of the path, and the capacity they freed is used by the region at the start of the path.` : ''}`,
        why: limitedByDemand && !tight
          ? `${fmt(b)} req/s is all the traffic that was still waiting to be routed.`
          : `${fmt(b)} req/s is the <b>bottleneck</b>: the smallest remaining capacity on the path, on <b>${esc(tight.label.replace(' [Residual]', ' (undo)'))}</b>. Sending more would overload that edge.`,
        result: `Cost added: ${fmt(b)} × ${fmt2(st.pathCost)} = <b>${fmt(st.incrementalPathCost)} pts</b>. Routed so far: <b>${fmt(st.cumulativeFlow)} of ${D} req/s</b>, total cost ${fmt(st.cumulativeObjectiveCost)} pts.
          ${edgeRows(st.edgeUpdates, costs, { flow: true, markBottleneck: true })}`,
        next: done ? 'All demand is routed. Update potentials once more, then the loop stops.' : 'Update the node potentials, then search for the next cheapest path.',
      };
    }
    case 'POTENTIAL_UPDATE': {
      const ch = (st.potentialShifts || []).filter(p => p.changed);
      const rows = ch.map(p => `<tr><td>${esc(nice(p.nodeName))}</td><td>${fmt2(p.prevPotential / SCALE)}</td><td>+${fmt2(p.dist / SCALE)}</td><td>${fmt2(p.newPotential / SCALE)}</td></tr>`).join('');
      return {
        title: 'Update the node potentials (Johnson)',
        what: `Each node's potential grows by its Dijkstra distance: <b>π(v) ← π(v) + d(v)</b>. ${ch.length} node${ch.length === 1 ? '' : 's'} changed.`,
        why: 'Pushing flow created reverse edges with negative cost. The new potentials keep every reduced cost ≥ 0, so the next Dijkstra run stays correct. This avoids running the slower Bellman-Ford each time.',
        result: ch.length ? `<table class="mini-table"><thead><tr><th>Node</th><th>π before</th><th>+ d</th><th>π after</th></tr></thead><tbody>${rows}</tbody></table>` : 'No potential changed (all distances were 0).',
        next: steps[i + 1]?.phase === 'TERMINATION' ? 'No demand is left, so the algorithm stops.' : 'Search again for the cheapest path using the new reduced costs.',
      };
    }
    case 'TERMINATION': {
      const d = st.details || {};
      const allowed = ctx.allowedRoutes;
      const delivered = parseFloat(d.total_flow_delivered || '0');
      const short = demandTotal - delivered;
      return {
        title: 'Stop: the plan is final',
        what: `The loop stops: ${esc(d.termination_reason || '')}. It used <b>${esc(d.total_iterations || '')}</b> augmenting paths.
          ${short >= 1 ? `<br><b>Demand could not all be routed:</b> no augmenting path from S to T is left, so ${fmt(delivered)} req/s is the
          <b>maximum flow</b> (max-flow = min-cut). ${fmt(short)} req/s are unserved.` : ''}`,
        why: 'Each step used the cheapest path available at that moment, and reverse edges let later steps correct earlier ones, so no cheaper way to serve this demand exists.',
        result: `Delivered <b>${esc(d.total_flow_delivered || '')}</b> at a total cost of <b>${fmt(parseFloat(String(d.total_continuous_cost || '0').replace('$', '')))} pts</b>.`,
        next: allowed
          ? 'This tick kept its current routes, so this run was restricted to the routes already in use (3 % rule). The router applies this plan.'
          : 'The router applies this plan: the traffic shown on the live graph is exactly this result.',
      };
    }
    default:
      return explainGeneric(st, steps[i + 1]);
  }
}

function explainGeneric(st, next) {
  const det = Object.entries(st.details || {}).slice(0, 8)
    .map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${esc(String(v).slice(0, 120))}</td></tr>`).join('');
  return {
    title: st.action || st.phase,
    what: esc(st.description || ''),
    why: 'This algorithm follows its own fixed rule for each region; it does not search for the global minimum cost.',
    result: det ? `<table class="mini-table"><tbody>${det}</tbody></table>` : '-',
    next: next ? esc(next.action || next.phase) : 'Done.',
  };
}
