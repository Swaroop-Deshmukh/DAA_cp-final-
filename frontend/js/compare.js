/** Compare view: all algorithms on one frozen snapshot from the live history. */

import { ApiService } from './api.js';
import { MCMF, esc, fmt, fmt2, mmss } from './format.js';

const WHY = {
  'Min-Cost Max-Flow': 'Optimises all regions together and can undo earlier choices through reverse edges, so it reaches the minimum total cost.',
  'Greedy Cost': 'Each region takes its cheapest link in turn. Early regions can grab capacity that later regions needed more, so it overloads servers.',
  'Nearest Server': 'Only looks at latency. It ignores bandwidth price, cache misses and server load, so busy nearby servers fill up.',
  'Round Robin': 'Spreads traffic evenly regardless of distance, so many requests travel to far-away servers (high latency).',
  'Edmonds-Karp': 'Maximises the amount of flow using fewest-edge paths, but cost is not part of its goal - so cost is high.',
};

export const Compare = {
  loaded: false,

  init() {
    document.getElementById('btnBench').addEventListener('click', () => this.run());
    document.getElementById('algoGrid').innerHTML = Object.entries(WHY).map(([k, v]) => `
      <div class="algo-card"><div class="name">${esc(k)}</div><p>${esc(v)}</p></div>`).join('');
  },

  async open(preferTick = null) {
    const sel = document.getElementById('benchTick');
    try {
      const hist = await ApiService.getInspectorHistory();
      sel.innerHTML = '<option value="">Latest tick</option>' + hist.slice().reverse().map(h =>
        `<option value="${h.tick}">#${h.tick} · ${mmss(h.sim_time_sec)} · ${esc(h.phase)}${h.action === 'HOLD' ? '' : ` (${esc(h.action.toLowerCase())})`}</option>`).join('');
      if (preferTick !== null && [...sel.options].some(o => o.value === String(preferTick))) sel.value = String(preferTick);
    } catch (e) { /* history unavailable: latest only */ }
    if (!this.loaded || preferTick !== null) { this.loaded = true; this.run(); }
  },

  async run() {
    const v = document.getElementById('benchTick').value;
    const body = document.getElementById('benchTable');
    body.innerHTML = '<tr><td colspan="10">Running all algorithms on this instant...</td></tr>';
    try {
      this.render(await ApiService.benchmarkSnapshot(v ? +v : null));
    } catch (e) {
      body.innerHTML = `<tr><td colspan="10">Comparison failed: ${esc(e.message)}</td></tr>`;
    }
  },

  render(b) {
    const cong = (b.congested_links || []).map(c => `${c.region} → ${c.server} +${c.delay_ms} ms`).join(', ') || 'none';
    const cache = b.cache_hit_ratio === null || b.cache_hit_ratio === undefined ? 'normal' : `${Math.round(b.cache_hit_ratio * 100)} %`;
    document.getElementById('benchContext').innerHTML = `
      <span class="chip chip-accent">Tick #${b.tick}</span>
      <span class="item"><b>${esc(b.scenario?.title)}</b> · ${esc(b.scenario?.phase)}</span>
      <span class="item">Demand <b>${fmt(b.total_demand)} req/s</b></span>
      <span class="item">Failed <b>${esc((b.failed_servers || []).join(', ') || 'none')}</b></span>
      <span class="item">Congestion <b>${esc(cong)}</b></span>
      <span class="item">Cache <b>${cache}</b></span>`;

    const rows = [...b.results];
    if (b.live_plan) rows.push(b.live_plan);
    const mc = rows.find(r => r.strategy === MCMF);
    const others = rows.filter(r => r.strategy !== MCMF && !r.strategy.startsWith('Live plan'));
    const nextBest = others.slice().sort((a, c) => a.total_cost - c.total_cost)[0];
    const win = document.getElementById('benchWinner');
    const ek = rows.find(r => r.strategy === 'Edmonds-Karp');
    if (mc && nextBest) {
      const save = nextBest.total_cost - mc.total_cost;
      const short = mc.unserved >= 1;
      win.hidden = false;
      win.innerHTML = `<div class="big">+${nextBest.cost_vs_mcmf_pct.toFixed(1)}%</div>
        <p>The best baseline, <b>${esc(nextBest.strategy)}</b>, costs <b>${nextBest.cost_vs_mcmf_pct.toFixed(1)}% more</b> than Min-Cost Max-Flow
        (${fmt(save)} pts more) on this instant. ${esc(WHY[nextBest.strategy] || '')}
        ${short && ek ? `<br><b>Demand exceeds capacity:</b> the maximum flow (Edmonds-Karp) is <b>${fmt(ek.delivered)} req/s</b>; MCMF delivers
          <b>${fmt(mc.delivered)} req/s</b> - the same maximum - at the lowest cost, so ${fmt(mc.unserved)} req/s are unavoidably unserved.` : ''}</p>`;
    } else { win.hidden = true; }

    const maxCost = Math.max(...rows.map(r => r.total_cost), 1);
    document.getElementById('benchTable').innerHTML = rows.map(r => {
      const isMc = r.strategy === MCMF;
      const pctTxt = isMc ? 'optimal' : `${r.cost_vs_mcmf_pct >= 0 ? '+' : ''}${r.cost_vs_mcmf_pct.toFixed(1)}%`;
      return `<tr class="${isMc ? 'best-row' : ''}">
        <td>${esc(r.strategy)}</td>
        <td><div class="metric-bar"><span class="mono" style="min-width:84px">${fmt(r.total_cost)}</span>
          <span class="track"><span class="fill ${isMc ? 'best' : ''}" style="display:block;width:${(r.total_cost / maxCost * 100).toFixed(1)}%"></span></span></div></td>
        <td class="num" style="color:${isMc ? 'var(--accent)' : r.cost_vs_mcmf_pct > 0.05 ? 'var(--warn)' : 'inherit'}">${pctTxt}</td>
        <td class="num">${fmt(r.delivered)}${ek && Math.abs(r.delivered - ek.delivered) < 1 && ek.delivered < b.total_demand - 0.5 ? ' <span class="chip chip-accent" title="equals the maximum flow">max</span>' : ''}</td>
        <td class="num" style="color:${r.unserved >= 1 ? 'var(--bad)' : 'inherit'}">${fmt(r.unserved)}</td>
        <td class="num">${fmt(r.origin_served)}</td>
        <td class="num">${fmt2(r.avg_latency_ms)} ms</td>
        <td><div class="metric-bar"><span class="mono" style="min-width:52px">${r.edge_capacity_used_pct.toFixed(1)}%</span>
          <span class="track"><span class="fill ${isMc ? 'best' : ''}" style="display:block;width:${Math.min(100, r.edge_capacity_used_pct).toFixed(1)}%"></span></span></div></td>
        <td class="num">${r.max_server_util_pct.toFixed(1)}%</td>
        <td class="num">${r.solve_time_us} μs</td>
      </tr>`;
    }).join('');
  },
};
