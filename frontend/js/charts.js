/**
 * Tiny single-series step sparkline for the KPI tiles (one series: no legend; the tile title names it).
 * 2px line, faint baseline grid, last point marked, hover shows tick + value.
 */

const NS = 'http://www.w3.org/2000/svg';

export function sparkline(svg, points, { color = '#2fe0c8', format = (v) => String(v) } = {}) {
  const w = svg.clientWidth || 200, h = svg.clientHeight || 34;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (!points.length) { svg.innerHTML = ''; return; }
  const vals = points.map(p => p.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = 3;
  const n = points.length;
  const x = (i) => (n === 1 ? w : (i / (n - 1)) * (w - 2) + 1);
  const y = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);

  let d = `M ${x(0)} ${y(vals[0])}`;
  for (let i = 1; i < n; i++) d += ` H ${x(i)} V ${y(vals[i])}`;
  const area = `${d} V ${h} H ${x(0)} Z`;
  const gid = `g${svg.parentElement?.id || Math.random().toString(36).slice(2)}`;

  svg.innerHTML = `
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity="0.22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <line x1="0" y1="${h - 0.5}" x2="${w}" y2="${h - 0.5}" stroke="rgba(255,255,255,0.08)"/>
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${x(n - 1)}" cy="${y(vals[n - 1])}" r="3.2" fill="${color}" stroke="#111418" stroke-width="2"/>
    <line class="cross" y1="0" y2="${h}" stroke="rgba(255,255,255,0.35)" stroke-dasharray="2 2" opacity="0"/>
    <rect width="${w}" height="${h}" fill="transparent"/>`;

  const tip = document.getElementById('sparkTip');
  const cross = svg.querySelector('.cross');
  svg.onmousemove = (ev) => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((ev.clientX - r.left) / r.width) * (n - 1))));
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('opacity', 1);
    tip.textContent = `tick #${points[i].t} · ${format(points[i].v)}`;
    tip.style.display = 'block';
    tip.style.left = `${ev.clientX + 12}px`;
    tip.style.top = `${ev.clientY - 30}px`;
  };
  svg.onmouseleave = () => { cross.setAttribute('opacity', 0); tip.style.display = 'none'; };
}
