/** Small shared helpers and the fixed topology constants (same values as the C++ sample network). */

export const REGIONS = ['Pune', 'Mumbai', 'Delhi', 'Bangalore', 'Hyderabad'];
export const SERVERS = ['Pune Server', 'Mumbai Server', 'Delhi Server', 'Bangalore Server'];
export const ORIGIN = 'Origin Server';
export const CAPACITY = { 'Pune Server': 5000, 'Mumbai Server': 6000, 'Delhi Server': 4500, 'Bangalore Server': 5000 };
export const BAND_COSTS = [0, 6, 15, 60];
export const ORIGIN_CAPACITY = 6000;   // finite on purpose (must match the C++ engine)
export const MCMF = 'Min-Cost Max-Flow';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = (n) => Math.round(n || 0).toLocaleString('en-US');
export const fmt2 = (n) => (n ?? 0).toFixed(2);
export const pct = (n, d = 0) => `${(n ?? 0).toFixed(d)}%`;
export const mmss = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Which load band (0..3) a server is in at this load. */
export const bandOf = (load, cap) => (cap > 0 ? Math.min(3, Math.floor(load / (cap / 4) + 1e-9)) : 0);

export function toast(msg, kind = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 4500);
}

/** Region -> server display names without the " Server" suffix, for compact labels. */
export const short = (name) => String(name).replace(' Server', '');
