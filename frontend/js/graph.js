/**
 * The flow network drawn as the hero canvas:
 *
 *   Source S -> 5 regions -> 4 edge servers -> Sink T        (+ region -> Origin -> T fallback)
 *
 * This is exactly the graph the C++ engine solves. The DOM is built once; update() only
 * changes attributes, so the animated traffic particles keep running between ticks.
 *
 * update(state) draws either a live tick or one step of the algorithm trace:
 *   state = {
 *     demands: {region: req/s}, failed: Set, congestion: {"Region|Server": ms},
 *     flows:   {"S|Pune", "Pune|Pune Server", "Pune|Origin Server", "Pune Server|T", "Origin Server|T": req/s},
 *     caps:    {edgeKey: capacity}            (optional, step mode)
 *     path:    [edgeKey, ...], undo: Set(edgeKey)   (optional, step mode: the augmenting path)
 *     tags:    {nodeName: "d = 17.80"}            (optional, step mode: Dijkstra distances / potentials)
 *     mode:    'live' | 'step'
 *   }
 */

import { REGIONS, SERVERS, ORIGIN, CAPACITY, ORIGIN_CAPACITY, fmt, short, bandOf } from './format.js';

const NS = 'http://www.w3.org/2000/svg';
const POS = { S: { x: 56, y: 280 }, T: { x: 944, y: 280 } };
REGIONS.forEach((r, i) => { POS[r] = { x: 250, y: 64 + i * 108 }; });
SERVERS.forEach((s, i) => { POS[s] = { x: 640, y: 64 + i * 108 }; });
POS[ORIGIN] = { x: 640, y: 496 };

const COLORS = {
  region: '#4a86f7', server: '#14b39b', origin: '#b778e8', route: '#3fb5d6',
  warn: '#f0a43a', bad: '#f25563', faint: 'rgba(255,255,255,0.075)', infra: 'rgba(200,215,225,0.28)',
};

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function curve(a, b, padA = 22, padB = 24) {
  const x1 = a.x + padA, x2 = b.x - padB, mx = (x1 + x2) / 2;
  return { d: `M ${x1} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${x2} ${b.y}`, x1, x2, y1: a.y, y2: b.y, mx };
}
function pointAt(c, t) {
  const u = 1 - t;
  return {
    x: c.x1 * u * u * u + c.mx * 3 * u * t + c.x2 * t * t * t,
    y: c.y1 + (c.y2 - c.y1) * (3 * t * t - 2 * t * t * t),
  };
}

export class FlowGraph {
  constructor(svg) {
    this.svg = svg;
    this.edges = {};   // key -> {path, particle, label, labelText, labelRect, curve, kind}
    this.nodes = {};   // name -> {g, core, ring, sub, tag, tagText, tagRect}
    this.build();
  }

  build() {
    const svg = this.svg;
    svg.innerHTML = '';
    const defs = el('defs', {}, svg);
    const glow = el('filter', { id: 'glow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
    el('feGaussianBlur', { stdDeviation: '3', result: 'b' }, glow);
    const merge = el('feMerge', {}, glow);
    el('feMergeNode', { in: 'b' }, merge);
    el('feMergeNode', { in: 'SourceGraphic' }, merge);
    const soft = el('filter', { id: 'soft', x: '-80%', y: '-80%', width: '260%', height: '260%' }, defs);
    el('feGaussianBlur', { stdDeviation: '7' }, soft);

    this.layerEdges = el('g', {}, svg);
    this.layerPath = el('g', {}, svg);
    this.layerLabels = el('g', {}, svg);
    this.layerNodes = el('g', {}, svg);

    const addEdge = (key, from, to, kind, padA, padB) => {
      const c = curve(POS[from], POS[to], padA, padB);
      const id = `e-${Object.keys(this.edges).length}`;
      const path = el('path', { id, d: c.d, class: 'g-edge', stroke: COLORS.faint, 'stroke-width': 1.2 }, this.layerEdges);
      const title = el('title', {}, path);
      let particle = null;
      if (kind === 'route' || kind === 'origin') {
        particle = el('circle', { r: 2.4, fill: '#fff', class: 'g-particle', opacity: 0 }, this.layerEdges);
        const am = el('animateMotion', { dur: kind === 'origin' ? '2.8s' : '2.1s', repeatCount: 'indefinite' }, particle);
        el('mpath', { href: `#${id}` }, am);
      }
      const label = el('g', { class: 'g-label', opacity: 0 }, this.layerLabels);
      const labelRect = el('rect', { x: -26, y: -8, width: 52, height: 15, rx: 3 }, label);
      const labelText = el('text', { y: 3, 'text-anchor': 'middle' }, label);
      this.edges[key] = { path, title, particle, label, labelRect, labelText, curve: c, kind, from, to };
    };

    REGIONS.forEach(r => addEdge(`S|${r}`, 'S', r, 'infra', 14, 22));
    REGIONS.forEach(r => SERVERS.forEach(s => addEdge(`${r}|${s}`, r, s, 'route', 22, 30)));
    REGIONS.forEach(r => addEdge(`${r}|${ORIGIN}`, r, ORIGIN, 'origin', 22, 30));
    SERVERS.forEach(s => addEdge(`${s}|T`, s, 'T', 'infra', 30, 14));
    addEdge(`${ORIGIN}|T`, ORIGIN, 'T', 'infra', 30, 14);

    const addNode = (name, kind) => {
      const p = POS[name];
      const g = el('g', { class: 'g-node', transform: `translate(${p.x},${p.y})` }, this.layerNodes);
      const title = el('title', {}, g);
      const color = kind === 'region' ? COLORS.region : kind === 'server' ? COLORS.server : kind === 'origin' ? COLORS.origin : '#8b98a3';
      const r = kind === 'endpoint' ? 12 : 18;
      el('circle', { r: r + 14, fill: color, opacity: 0.1, filter: 'url(#soft)' }, g);
      let ring = null, ringBg = null;
      if (kind === 'server') {
        const R = 27, C = 2 * Math.PI * R;
        ringBg = el('circle', { r: R, fill: 'none', stroke: 'rgba(255,255,255,0.08)', 'stroke-width': 4 }, g);
        ring = el('circle', { r: R, fill: 'none', stroke: color, 'stroke-width': 4, 'stroke-dasharray': C, 'stroke-dashoffset': C, 'stroke-linecap': 'round', transform: 'rotate(-90)' }, g);
        ring._C = C;
      }
      const core = el('circle', { r, fill: '#0d1115', stroke: color, 'stroke-width': 1.6, class: 'g-core' }, g);
      const dot = el('circle', { r: kind === 'endpoint' ? 3.5 : 6, fill: color }, g);
      const big = kind !== 'endpoint';
      const nameText = el('text', { class: 'g-node-name', x: 0, y: big ? -37 : -22, 'text-anchor': 'middle' }, g);
      nameText.textContent = name === 'S' ? 'Source S' : name === 'T' ? 'Sink T' : name;
      const sub = el('text', { class: 'g-node-sub', x: 0, y: big ? 47 : 30, 'text-anchor': 'middle' }, g);
      const tag = el('g', { class: 'g-node-tag', opacity: 0, transform: kind === 'endpoint' ? 'translate(0,-44)' : 'translate(66,0)' }, g);
      const tagRect = el('rect', { x: -34, y: -10, width: 68, height: 17, rx: 4 }, tag);
      const tagText = el('text', { y: 3, 'text-anchor': 'middle' }, tag);
      this.nodes[name] = { g, title, core, dot, ring, ringBg, sub, tag, tagRect, tagText, kind, color };
    };

    addNode('S', 'endpoint');
    addNode('T', 'endpoint');
    REGIONS.forEach(r => addNode(r, 'region'));
    SERVERS.forEach(s => addNode(s, 'server'));
    addNode(ORIGIN, 'origin');
  }

  update(st) {
    const step = st.mode === 'step';
    const flows = st.flows || {};
    const failed = st.failed || new Set();
    const cong = st.congestion || {};
    const routeFlows = Object.entries(flows).filter(([k]) => this.edges[k] && this.edges[k].kind !== 'infra').map(([, v]) => v);
    const maxFlow = Math.max(1500, ...routeFlows);
    const pathSet = new Set(st.path || []);
    const undo = st.undo || new Set();

    // ---- edges
    for (const [key, e] of Object.entries(this.edges)) {
      const f = Math.max(0, flows[key] || 0);
      const on = f >= 1;
      let stroke = COLORS.faint, width = 1.1, dash = '', opacity = 1;
      if (e.kind === 'infra') {
        stroke = on ? COLORS.infra : 'rgba(255,255,255,0.05)';
        width = on ? 1 + 3 * Math.min(1, f / 6000) : 1;
        opacity = step ? 1 : 0.7;
      } else {
        const toFailed = failed.has(e.to);
        const delay = cong[key] || 0;
        if (e.kind === 'origin') {
          stroke = on ? COLORS.origin : 'transparent';
          dash = '7 5';
        } else if (toFailed) {
          stroke = 'rgba(242,85,99,0.35)'; dash = '2 5';
        } else if (delay) {
          stroke = on ? COLORS.warn : 'rgba(240,164,58,0.55)'; dash = '7 5';
        } else if (on) {
          stroke = COLORS.route;
        }
        if (on) width = 1.6 + 6.5 * (f / maxFlow);
        if (step && !on && !pathSet.has(key)) opacity = 0.7;
      }
      e.path.setAttribute('stroke', stroke);
      e.path.setAttribute('stroke-width', width.toFixed(2));
      e.path.setAttribute('stroke-dasharray', dash);
      e.path.setAttribute('opacity', opacity);
      const capTxt = st.caps && st.caps[key] !== undefined ? ` of capacity ${fmt(st.caps[key])}` : '';
      const delayTxt = cong[key] ? ` · congested +${cong[key]} ms` : '';
      e.title.textContent = `${e.from === 'S' ? 'Source' : e.from} → ${e.to === 'T' ? 'Sink' : e.to}: ${fmt(f)} req/s${capTxt}${delayTxt}`;
      if (e.particle) e.particle.setAttribute('opacity', on && !st.noParticles ? 0.85 : 0);

      // labels: traffic on region->server / origin routes (live), and on path edges (step)
      const showLabel = (on && e.kind !== 'infra') || pathSet.has(key);
      if (showLabel) {
        const idx = e.kind === 'origin' ? 4 : SERVERS.indexOf(e.to);
        const t = e.kind === 'infra' ? 0.5 : [0.17, 0.32, 0.47, 0.62, 0.5][Math.max(0, idx)];
        const p = pointAt(e.curve, t);
        let text = fmt(f);
        if (step && st.caps && st.caps[key] !== undefined) text = `${fmt(f)}/${fmt(st.caps[key])}`;
        e.labelText.textContent = text;
        const w = Math.max(40, text.length * 6.4 + 12);
        e.labelRect.setAttribute('x', -w / 2); e.labelRect.setAttribute('width', w);
        e.labelRect.setAttribute('stroke', pathSet.has(key) ? (undo.has(key) ? COLORS.warn : '#2fe0c8') : stroke === 'transparent' ? COLORS.origin : stroke);
        e.label.setAttribute('transform', `translate(${p.x.toFixed(1)},${(p.y - 6).toFixed(1)})`);
        e.label.setAttribute('opacity', 1);
      } else {
        e.label.setAttribute('opacity', 0);
      }
    }

    // ---- highlighted augmenting path (step mode)
    this.layerPath.innerHTML = '';
    for (const key of st.path || []) {
      const e = this.edges[key];
      if (!e) continue;
      el('path', { d: e.curve.d, class: `g-path${undo.has(key) ? ' undo' : ''}`, 'stroke-width': 3.2 }, this.layerPath);
    }

    // ---- nodes
    const loads = {};
    SERVERS.forEach(s => { loads[s] = Math.max(0, flows[`${s}|T`] || 0); });
    const originFlow = Math.max(0, flows[`${ORIGIN}|T`] || 0);
    const demand = st.demands || {};
    const totalDemand = REGIONS.reduce((a, r) => a + (demand[r] || 0), 0);
    const served = SERVERS.reduce((a, s) => a + loads[s], 0) + originFlow;
    const unserved = st.mode === 'step' ? 0 : Math.max(0, totalDemand - served);

    for (const [name, n] of Object.entries(this.nodes)) {
      let sub = '', title = name;
      if (n.kind === 'region') {
        sub = `${fmt(demand[name])} req/s`;
        if (step) sub = `${fmt(flows[`S|${name}`])} / ${fmt(demand[name])}`;
        title = `${name}: ${fmt(demand[name])} req/s demand`;
      } else if (n.kind === 'server') {
        const isFailed = failed.has(name);
        const cap = CAPACITY[name];
        const load = loads[name];
        const p = cap ? load / cap : 0;
        n.core.setAttribute('stroke', isFailed ? COLORS.bad : n.color);
        n.dot.setAttribute('fill', isFailed ? COLORS.bad : n.color);
        n.ring.setAttribute('stroke-dashoffset', n.ring._C * (1 - Math.min(1, p)));
        const band = bandOf(load, cap);
        n.ring.setAttribute('stroke', isFailed ? COLORS.bad : p >= 0.999 ? COLORS.bad : band >= 3 ? COLORS.warn : n.color);
        sub = isFailed ? 'FAILED · capacity 0' : `${fmt(load)} / ${fmt(cap)} · ${Math.round(p * 100)}%`;
        title = isFailed ? `${name} has failed` : `${name}: ${fmt(load)} of ${fmt(cap)} req/s (load band ${band + 1} of 4)`;
      } else if (n.kind === 'origin') {
        const full = originFlow >= ORIGIN_CAPACITY - 1;
        sub = originFlow >= 1 ? `${fmt(originFlow)} / ${fmt(ORIGIN_CAPACITY)}${full ? ' · FULL' : ''}` : `idle · capacity ${fmt(ORIGIN_CAPACITY)}`;
        n.core.setAttribute('stroke-width', originFlow >= 1 ? 2.6 : 1.6);
        n.core.setAttribute('stroke', full ? COLORS.bad : n.color);
        title = `Origin Server: fallback when edge capacity runs out (capacity ${fmt(ORIGIN_CAPACITY)} req/s)`;
      } else if (name === 'S') {
        sub = `${fmt(totalDemand)} req/s`;
        title = 'Source S: all user requests enter here';
        n.core.setAttribute('stroke', unserved >= 1 ? COLORS.bad : n.color);
      } else {
        sub = `${fmt(served)} served`;
        title = 'Sink T: every served request ends here';
      }
      n.sub.textContent = sub;
      n.title.textContent = title;
      const tag = (st.tags && st.tags[name]) || (name === 'S' && unserved >= 1 ? `${fmt(unserved)} unserved` : null);
      n.tag.classList.toggle('bad', name === 'S' && unserved >= 1 && !(st.tags && st.tags[name]));
      if (tag) {
        n.tagText.textContent = tag;
        const w = Math.max(44, tag.length * 6.6 + 12);
        n.tagRect.setAttribute('x', -w / 2); n.tagRect.setAttribute('width', w);
        n.tag.setAttribute('opacity', 1);
      } else {
        n.tag.setAttribute('opacity', 0);
      }
    }
  }
}

/** Convert a live tick (or frozen snapshot) into graph state. */
export function liveState(tick) {
  const flows = {};
  for (const a of tick.routing?.allocations || []) {
    const from = a.from === 'Source (S)' ? 'S' : a.from;
    const to = a.to === 'Sink (T)' ? 'T' : a.to;
    const key = `${from}|${to}`;
    flows[key] = (flows[key] || 0) + a.flow;
  }
  const congestion = {};
  for (const c of tick.congested_links || []) congestion[`${c.region}|${c.server}`] = c.delay_ms;
  return { mode: 'live', flows, demands: tick.demands, failed: new Set(tick.failed_servers || []), congestion };
}

export { short };
