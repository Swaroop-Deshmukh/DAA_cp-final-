# Pause & Explain (Routing Decision Inspector)

Pause the live simulation at any instant and the dashboard explains that exact routing decision: what happened,
why, and how Min-Cost Max-Flow arrived at it, step by step on the network graph.

## How an instant gets frozen

Any of these freezes the current (or a chosen) tick:

| Action | Result |
|---|---|
| **Inspect** (toolbar) | pauses and opens the Inspect page for the latest tick |
| **Pause** / Space, then **Open inspector →** in the sidebar | same, in two steps |
| **Auto-pause** | the backend pauses itself on every tick whose routes changed; the sidebar offers **Open inspector →** |
| clicking a line in the **Decision trace** | pauses and opens that past tick (last 150 ticks are kept) |
| **‹ Older / Newer ›** or the tick list on the Inspect page | moves between recorded ticks |

The Inspect page has its own URL (`#/inspect/<tick>`), so the browser's Back/Forward buttons work.

The frontend then calls `GET /api/inspector/snapshot/{tick}`. The backend re-runs the C++ engine on the stored inputs
of that tick with tracing on (including the route restriction if the tick kept its routes). The engine is
deterministic, so the trace reproduces the recorded result; the backend checks this and reports `trace_consistent`.

**Back to live** returns to the Live page and resumes the simulation.

## What the Inspect page shows

A large graph of the flow network with a step player underneath (⏮ ‹ Prev ▶ Play Next › ⏭, slider, ← →), and a
panel with four tabs:

| Tab | Content |
|---|---|
| **Decision** | scenario context; the four questions *What changed? What did the router do? Why? Result*; the route-stability check (keep-routes cost vs best cost and the 3 % threshold); the full network state at that instant |
| **Algorithm steps** | every step of the engine's run (graph init, Dijkstra path search, flow augmentation, potential update, termination). Selecting a step redraws the graph for that moment: `flow / capacity` on edges, the chosen path highlighted, reverse-edge "undo" segments in amber, and Dijkstra distances `d` or potentials `π` on the nodes. Each step explains *what is happening, why it is needed, the result, what happens next*, with tables of the path's edge costs and of flow/room before → after (bottleneck marked). The same instant can be replayed with another algorithm. |
| **Route costs** | per region: the cost formula of every destination (`C = 1.0 × latency + 1.5 × bandwidth price + (1 − hit ratio) × 20`) with real values, which ones are used, and each server's current load band |
| **Terms** | glossary (flow network, capacity, routing cost, load bands, Origin fallback, MCMF, SSP, residual graph, reverse edge, augmenting path, bottleneck, Dijkstra, reduced cost & Johnson potentials, route-stability rule, complexity), each illustrated with numbers from this instant |

## Where the step data comes from

`frontend/js/trace.js` replays the engine trace:

* each `FLOW_AUGMENT` step carries the new flow of every edge on the path; applying them in order gives the flow on
  every edge after every step (a `[Residual]` edge means flow is taken back from the original edge);
* `PATH_SEARCH` steps carry the path and the Dijkstra distances; `POTENTIAL_UPDATE` steps carry π before/after;
* costs in the trace are scaled ×100 (integer arithmetic in C++) and shown divided by 100.

Nothing is estimated in the browser: every number shown comes from the snapshot or the trace.

## Correctness checks

The Live page (every tick) and the Inspect page (frozen tick) recompute these in the browser from the engine output:
all demand served, flow conservation at every region, no server above capacity, no link above bandwidth, failed
servers carry no traffic, total cost = Σ flow × unit cost, kept routes within 3 % of optimal (HOLD ticks), and on the
Inspect page that the trace re-run reproduces the recorded tick.
