# Adaptive CDN Router

A CDN traffic-management simulation that shows how a Design and Analysis of Algorithms technique,
**Min-Cost Max-Flow (Successive Shortest Path + Dijkstra + Johnson potentials)**, decides where every user request
should go.

Five regions (Pune, Mumbai, Delhi, Bangalore, Hyderabad) send traffic every second to four edge servers
(Pune, Mumbai, Delhi, Bangalore) with a central Origin Server as fallback. The router respects server capacity and
link bandwidth while minimising a cost made of latency, bandwidth price, cache misses and server load. It reacts to
demand surges, congestion and outages, but does not change routes for small fluctuations.

## Quick start (Windows)

```powershell
.\start.bat
```

or manually:

```powershell
pip install -r backend\requirements.txt
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/`. The simulation starts automatically.

The compiled engine is included at `cpp-engine/build/Release/cdn_router.exe`. To rebuild it (CMake + a C++17 compiler):

```powershell
cmake -B cpp-engine/build -S cpp-engine
cmake --build cpp-engine/build --config Release
```

## What you can do

* **Live routing** - the flow network (S → regions → servers → T, Origin fallback) updates every tick; pick a scenario
  (demand surge, server outage, link congestion, edge capacity exhausted, cache warm-up, cascading failure) or inject
  events by hand. A decision trace in the sidebar lists every meaningful decision.
* **Pause & explain** - pause at any instant (or auto-pause on every reroute) and the sidebar explains that decision:
  what changed, what the router did, why, the result; then the exact C++ MCMF run step by step on the graph
  (Dijkstra paths, bottlenecks, reverse-edge undo, potentials), the cost of every route, and a glossary using that
  instant's numbers.
* **Compare algorithms** - run MCMF, Greedy Cost, Nearest Server, Round Robin and Edmonds-Karp on the same frozen tick.

## Project layout

```
backend/      FastAPI: simulated traffic, scenarios, decision policy, WebSocket/REST API, tests
cpp-engine/   C++17 routing engine: network model, cost model, flow graph, MCMF, Edmonds-Karp, baselines
frontend/     web dashboard
docs/         documentation (start with final-demo-guide.md)
start.bat     one-click launch
```

Details: [docs/architecture.md](docs/architecture.md).

## Tests

```powershell
python -m pytest backend/tests -q              # backend + engine integration
.\cpp-engine\build\Release\cdn_router.exe      # engine self-test (64 checks)
```

## Documentation

| File | Contents |
|---|---|
| [docs/final-demo-guide.md](docs/final-demo-guide.md) | step-by-step presentation script + likely questions |
| [docs/worked-example.md](docs/worked-example.md) | one real decision traced step by step (all 13 augmenting paths) + syllabus mapping |
| [docs/continuous-simulation.md](docs/continuous-simulation.md) | traffic model, scenarios, route-stability rule, cost model, live API |
| [docs/algorithms.md](docs/algorithms.md) | MCMF, Johnson potentials, baselines, Edmonds-Karp, complexity |
| [docs/routing-decision-inspector.md](docs/routing-decision-inspector.md) | pause & explain: how a frozen instant is explained |
| [docs/viva-questions.md](docs/viva-questions.md) | viva questions with answers |
| [docs/architecture.md](docs/architecture.md) | components, data flow, folder structure, API |

## Scope and limits

Traffic is simulated (smooth daily pattern + noise + scripted events); the topology is fixed (5 regions, 4 edge
servers, 1 origin with a finite capacity of 6,000 req/s, so demand can exceed the maximum flow). Routing results are real: every number shown is the C++ engine's output for that tick.
