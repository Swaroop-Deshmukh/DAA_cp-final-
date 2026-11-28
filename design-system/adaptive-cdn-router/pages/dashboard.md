# Page Design Specification: CDN Operations NOC Dashboard

> **Source:** `ui-ux-pro-max-skill` (Style: `data-dense-dashboard`, Palette: `dark-terminal-operations`)
> **Project:** Adaptive CDN Traffic Router NOC
> **Role:** Operations Console & Dynamic Flow Visualizer

---

## 1. Design System Parameters

- **Aesthetic**: Data-Dense Operations Console (Datadog / CloudWatch / Task Manager NOC)
- **Visual Density**: 9/10 (High density, 8-12px padding, 8px grid gaps)
- **Theme Mode**: Dark High-Contrast Terminal (`#0A0F1D` backdrop, `#111827` cards)
- **Typography**:
  - Code / Telemetry / Metrics: `JetBrains Mono`, `Fira Code`, monospace (`tabular-nums`)
  - Interface / Controls / Headings: `IBM Plex Sans`, `Inter`, sans-serif
- **Accent Philosophy**:
  - Live / Healthy: `#10B981` (Emerald 500)
  - Active Flow / Primary: `#38BDF8` (Sky 400) / `#3B82F6` (Blue 500)
  - Congestion / Warning: `#F59E0B` (Amber 500)
  - Outage / Out-of-band: `#EF4444` (Rose 500)
  - Muted Inactive: `#64748B` (Slate 500)

---

## 2. Token Architecture (`tokens.css`)

```css
:root {
  /* Surface Layers */
  --color-bg-base: #0a0f1d;
  --color-bg-surface: #111827;
  --color-bg-elevated: #1e293b;
  --color-bg-overlay: rgba(15, 23, 42, 0.85);

  /* Lines & Borders */
  --color-border: #1f293d;
  --color-border-subtle: #162032;
  --color-border-focus: #38bdf8;

  /* Typography Colors */
  --color-text-primary: #f8fafc;
  --color-text-secondary: #94a3b8;
  --color-text-muted: #64748b;

  /* Status Colors */
  --color-status-ok: #10b981;
  --color-status-ok-bg: rgba(16, 185, 129, 0.12);
  --color-status-warn: #f59e0b;
  --color-status-warn-bg: rgba(245, 158, 11, 0.12);
  --color-status-alarm: #ef4444;
  --color-status-alarm-bg: rgba(239, 68, 68, 0.12);
  --color-status-info: #38bdf8;
  --color-status-info-bg: rgba(56, 189, 248, 0.12);

  /* Typography Scale */
  --font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, monospace;
  --font-sans: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif;
  --text-xs: 0.75rem;    /* 12px */
  --text-sm: 0.8125rem;  /* 13px */
  --text-base: 0.875rem; /* 14px */
  --text-lg: 1rem;       /* 16px */
  --text-xl: 1.125rem;   /* 18px */
  --text-2xl: 1.25rem;   /* 20px */
  --text-3xl: 1.5rem;    /* 24px */

  /* Spacing Rhythm (8px Grid) */
  --space-3xs: 2px;
  --space-2xs: 4px;
  --space-xs: 6px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
  --space-xl: 24px;
  --space-2xl: 32px;

  /* Corner Geometry */
  --radius-sm: 4px;
  --radius-md: 6px;
  --radius-lg: 8px;
}
```

---

## 3. Component Guidelines

1. **KPI Stat Cards**:
   - Compact height, minimal padding (10px 14px), subtle top accent hairline (2px).
   - Value displayed in bold tabular monospace numbers (`font-size: 1.35rem`).
   - Micro-indicators and deltas placed inline with secondary labels.

2. **Simulation Controls & Telemetry**:
   - High-visibility status badge (`Live Stream Active`, `Paused`, `Idle`).
   - Clock & Step counters styled in glowing tabular monospace.
   - Clean button group with primary `Start` (emerald accent), `Step` (sky outline), `Inject Event` (amber subtle), and `Reset` (outline).

3. **Topology & Execution Graph Canvas**:
   - Dark grid graph background (`radial-gradient` or subtle SVG grid lines).
   - Regions and Servers represented by distinct geometric badges with health rings.
   - Augmenting paths highlighted in emerald, saturated/congested links in amber/red, active flows in sky-blue.

4. **Data Tables & Step Timeline**:
   - Dense rows (`height: 34px`), sticky header with subtle border.
   - Tabular alignment: numbers right-aligned, text left-aligned, status badges centered.
   - Interactive row hover highlight (`rgba(56, 189, 248, 0.08)`).

