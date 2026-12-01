/**
 * Correctness checks recomputed in the browser from the data of one tick (live tick or frozen snapshot).
 * They verify the C++ result independently: if any of these fails, something is wrong.
 */

import { REGIONS, SERVERS, CAPACITY, ORIGIN_CAPACITY, fmt, fmt2, esc } from './format.js';

export function computeChecks(t) {
  const r = t.routing || {};
  const allocs = r.allocations || [];
  const demand = t.total_demand || 0;
  const served = r.totalTrafficRouted || 0;
  const failed = new Set(t.failed_servers || []);
  const out = [];

  // All demand served - or, if not, prove the flow is maximal: no augmenting path S -> region -> X -> T is left.
  const unserved = Math.max(0, demand - served);
  if (unserved < 1) {
    out.push({ ok: true, text: 'All demand is served', detail: `${fmt(served)} of ${fmt(demand)} req/s (edge ${fmt(r.edgeTrafficRouted)} + origin ${fmt(r.originTrafficRouted)})` });
  } else {
    const originFull = (r.originTrafficRouted || 0) >= ORIGIN_CAPACITY - 1;
    const loadsU = r.serverUtilPct || {};
    const links = r.linkUtilPct || {};
    const openPath = [];
    for (const reg of REGIONS) {
      const outFlow = allocs.filter(a => a.from === reg).reduce((x, a) => x + a.flow, 0);
      if ((t.demands?.[reg] || 0) - outFlow < 1) continue;       // this region is fully served
      for (const s of SERVERS) {
        if (failed.has(s)) continue;
        const linkFull = (links[`${reg}->${s}`] ?? 100) >= 99.99;
        const serverFull = (loadsU[s] ?? 100) >= 99.99;
        if (!linkFull && !serverFull) openPath.push(`${reg} → ${s}`);
      }
      if (!originFull) openPath.push(`${reg} → Origin`);
    }
    out.push({
      ok: openPath.length === 0,
      text: 'Maximum flow delivered (demand exceeds capacity)',
      detail: openPath.length
        ? `unused capacity left: ${openPath.slice(0, 3).join(', ')}`
        : `${fmt(served)} of ${fmt(demand)} req/s; Origin full and every route from short regions saturated → ${fmt(unserved)} unserved`,
    });
  }

  // conservation: flow entering each region from S = flow leaving it, and never more than its demand
  const badRegions = REGIONS.filter(reg => {
    const inFlow = allocs.filter(a => a.from === 'Source (S)' && a.to === reg).reduce((x, a) => x + a.flow, 0);
    const outFlow = allocs.filter(a => a.from === reg).reduce((x, a) => x + a.flow, 0);
    const hasSourceEdges = allocs.some(a => a.from === 'Source (S)');
    const entering = hasSourceEdges ? inFlow : outFlow;   // baselines report region -> server allocations only
    return Math.abs(entering - outFlow) >= 1 || outFlow > (t.demands?.[reg] || 0) + 1;
  });
  out.push({
    ok: badRegions.length === 0,
    text: 'Flow conservation at every region',
    detail: badRegions.length ? `mismatch at ${badRegions.join(', ')}` : 'flow in from S = flow out, and ≤ demand',
  });

  const loads = r.serverLoads || {};
  let worst = null;
  for (const s of SERVERS) {
    const u = (loads[s] || 0) / CAPACITY[s];
    if (!worst || u > worst.u) worst = { s, u };
  }
  out.push({
    ok: SERVERS.every(s => (loads[s] || 0) <= CAPACITY[s] + 1e-6),
    text: 'No server above its capacity',
    detail: worst ? `busiest: ${worst.s} at ${(worst.u * 100).toFixed(1)}%` : '',
  });

  const linkUtil = Object.entries(r.linkUtilPct || {});
  const maxLink = linkUtil.reduce((m, [k, v]) => (v > m.v ? { k, v } : m), { k: '', v: 0 });
  out.push({
    ok: linkUtil.every(([, v]) => v <= 100 + 1e-6),
    text: 'No link above its bandwidth',
    detail: maxLink.k ? `fullest: ${maxLink.k.replace('->', ' → ')} at ${maxLink.v.toFixed(1)}%` : '',
  });

  const leak = [...failed].filter(s => (loads[s] || 0) > 0.5);
  out.push({
    ok: leak.length === 0,
    text: 'Failed servers carry no traffic',
    detail: failed.size ? `${[...failed].join(', ')}: ${leak.length ? 'TRAFFIC FOUND' : '0 req/s'}` : 'no server is down',
  });

  const sum = allocs.reduce((s, a) => s + (a.totalCost || 0), 0);
  const cost = r.totalRoutingCost || 0;
  out.push({
    ok: Math.abs(sum - cost) <= Math.max(1, cost * 1e-6),
    text: 'Total cost = Σ flow × unit cost',
    detail: `${fmt(sum)} = ${fmt(cost)} pts`,
  });

  const hc = t.decision?.hold_check;
  if (hc && t.decision.action === 'HOLD') {
    out.push({
      ok: hc.gap_pct <= hc.threshold_pct + 1e-9,
      text: 'Kept routes are within 3% of optimal',
      detail: `gap ${fmt2(hc.gap_pct)}%`,
    });
  }
  if (t.trace_consistent !== undefined) {
    out.push({
      ok: !!t.trace_consistent,
      text: 'Trace re-run reproduces this tick',
      detail: t.trace_consistent ? 'same total cost as the recorded decision' : 'MISMATCH',
    });
  }
  return out;
}

export function renderChecks(el, checks) {
  el.innerHTML = checks.map(c => `<li class="check" data-ok="${c.ok}"><span>${esc(c.text)}<small>${esc(c.detail)}</small></span></li>`).join('');
}
