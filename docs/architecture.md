# Architecture

```
 Browser (frontend/)            FastAPI backend (backend/)                      C++ engine (cpp-engine/)
 ───────────────────            ──────────────────────────                      ────────────────────────
 Live routing     ◄── WebSocket /ws/live ──  simulation_manager.py   ── subprocess ──►  cdn_router.exe --api run-dynamic
 Inspect decision ◄── REST /api/inspector ─  (tick loop, history)    ◄── JSON ─────   (build graph, run algorithm,
 Compare algorithms                           scenarios.py  (traffic)                    optional step-by-step trace)
                                              decision.py   (keep / change routes,
                                                             explanations)
```

## Responsibilities

| Layer | Owns | Does not do |
|---|---|---|
| **C++ engine** | Network model, cost formula, flow-graph construction, Min-Cost Max-Flow (SSP + Dijkstra + Johnson potentials), Edmonds-Karp / min-cut, baseline routers, decision trace | Keep any state between calls. Every call is: build network -> apply given state -> solve -> print JSON. |
| **Backend** | Simulated traffic, scenarios, injected events, the route-stability rule, plain-language explanations, snapshot history, WebSocket stream | Route traffic itself. Every routing number comes from the engine. |
| **Frontend** | Showing ticks, controls, the step-by-step trace viewer | Compute or invent data. |

## One tick

1. `scenarios.py` produces demand for 5 regions and the scenario state (failed servers, congested links, cache ratio).
2. `simulation_manager.py` calls `cpp_engine.run_dynamic(...)` (full network) and, if nothing important changed, again
   with `allowed_routes` = the routes in use.
3. `decision.py` picks the plan (keep routes if within 3 % of optimal) and writes the explanation.
4. The snapshot (inputs + engine output + decision + explanation) is stored in history (last 150 ticks) and sent as
   `LIVE_TICK` over the WebSocket.
5. The Inspector re-runs the engine on a stored snapshot with tracing on; since the engine is deterministic, the trace
   reproduces the same result (checked and reported as `trace_consistent`).

## Folder structure

```
backend/
  app.py                     FastAPI app: serves frontend/, /api/health, /api/network, live routes
  routes/live.py             /ws/live, /api/live/*, /api/inspector/*
  services/
    cpp_engine.py            runs cdn_router.exe and parses its JSON
    network_spec.py          topology + cost constants (mirrors the C++ sample network)
    scenarios.py             traffic generator + normal day + 7 scripted scenarios
    decision.py              change detection, route-stability rule, explanations
    simulation_manager.py    tick loop, history, inspector trace, benchmark
    validation.py            algorithm-name validation
  models/                    request/response schemas
  tests/                     pytest suite
cpp-engine/
  main.cpp                   --api commands + built-in self-test
  include/, src/             Network, CostCalculator, Graph, Algorithms (MCMF), EdmondsKarp,
                             BaselineRouters (Round Robin, Nearest, Greedy, MCMF/EK wrappers), DecisionTrace
  build/Release/cdn_router.exe
frontend/
  index.html, css/app.css    three pages: #/live, #/inspect/<tick>, #/compare/<tick>
  js/app.js                  page router, WebSocket, health lights, Live page
  js/graph.js                the flow-network SVG (live state or one algorithm step)
  js/inspect.js              Inspect page: snapshot + trace, step player, tabs
  js/trace.js                replays the C++ trace step by step + plain-language explanations
  js/sidebar.js              decision trace, explanation tabs (decision, steps, costs, terms)
  js/checks.js               correctness checks recomputed in the browser (incl. max-flow check)
  js/compare.js              Compare page
  js/charts.js, api.js, format.js   sparklines, REST calls, shared constants
docs/                        this folder
start.bat                    one-click launch (Windows)
```

## Pages

| Page | URL | What it shows |
|---|---|---|
| Live routing | `#/live` | flow network graph, controls, 6 live metrics, correctness checks, decision trace (fits one 1080p screen) |
| Inspect decision | `#/inspect/<tick>` | one frozen tick: decision, step-by-step MCMF replay on the graph, route costs, glossary |
| Compare algorithms | `#/compare/<tick>` | all 5 algorithms on the same tick: cost, delivered, unserved, latency, edge capacity used |

Top-bar status lights: **Stream** (WebSocket), **C++ engine** (`/api/health`, every 15 s), **freshness** (time since the last tick).

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | engine binary found and runnable |
| `GET /api/network` | static topology: regions, servers, links, capacities |
| `WS /ws/live` | tick stream + control actions |
| `/api/live/*` | start, pause, resume, reset, step, config, scenario, scenarios, inject, status |
| `/api/inspector/*` | history, snapshot/{tick}, latest, replay (other algorithm), benchmark |

Full request/response details: run the app and open `http://127.0.0.1:8000/docs` (Swagger), or see
[continuous-simulation.md](continuous-simulation.md#6-live-api).
