# Continuous Simulation, Scenarios and Routing Decisions

This page explains what happens on every simulation tick, where the traffic numbers come from,
and how the router decides whether to keep or change its routes.

Code: `backend/services/scenarios.py`, `backend/services/decision.py`, `backend/services/simulation_manager.py`,
C++ engine in `cpp-engine/`.

---

## 1. One tick, step by step

A tick runs every 1 s by default (speed 0.5x - 5x). Each tick:

1. **Generate demand** for the 5 regions (Pune, Mumbai, Delhi, Bangalore, Hyderabad).
2. **Apply the scenario phase** (surge, outage, congestion, cache change) and any events injected by hand.
3. **Ask the C++ engine** for the best routing (Min-Cost Max-Flow on the full network).
4. **Route-stability check**: if nothing important changed, also ask the engine for the best routing that only uses
   the routes already in use, and keep those routes if they are almost as cheap (section 4).
5. **Record a snapshot**: inputs + engine output + decision + explanation. The last 150 snapshots are kept for the
   Inspector and the Benchmark.
6. **Stream** the tick to the dashboard over the WebSocket `/ws/live`.

The engine is deterministic: the same inputs always give the same flows. That is why the Inspector can freeze a tick and
re-run it with tracing switched on, and get exactly the same answer (it checks this and warns if not).

---

## 2. Traffic model

```
demand(region, t) = base(region) x daily_wave(t) x (1 + noise(region, t)) x scenario_multiplier x manual_spike
```

| Part | Value | Why |
|---|---|---|
| base | Pune 2,500, Mumbai 3,500, Delhi 2,000, Bangalore 2,500, Hyderabad 1,500 req/s | 12,000 req/s total; edge capacity is 20,500 |
| daily_wave | 1 + 0.08 x sin(2 pi t / 240) | slow day/night pattern (one "day" = 240 ticks) |
| noise | AR(1): n(t) = 0.8 n(t-1) + N(0, sigma), clipped to +/-8 % | consecutive ticks differ by ~1-2 %, like real traffic (no random jumps) |
| sigma | 0.8 % normal mode, 2 % stress mode | stress mode is noisier |
| manual spike | x2 when injected, fades back by 7 % per tick | a spike decays naturally |

---

## 3. Scenarios

Each scenario is a short scripted story. The first 4 ticks are calm, so you can see the "before" state.

| Scenario | What happens | What it demonstrates |
|---|---|---|
| Normal day | only small demand changes | routes stay stable ("Routes kept") |
| Regional demand surge (Mumbai) | Mumbai x2.3 over 8 ticks, holds, then falls back | one region split across several servers; server load bands |
| Server outage and recovery (Delhi) | Delhi Server fails at tick 4, recovers at tick 20 | failover, then traffic moving back |
| Network congestion (Pune link) | Pune -> Pune Server +35 ms from tick 4 to 20 | rerouting because a path got *more expensive*, not because it failed |
| Edge capacity exhausted (festival peak) | all regions x2 (~24,000 req/s > 20,500 edge capacity) | Origin Server spillover starts and stops |
| Cache purge and warm-up | hit ratio 40 % -> 92 %, then back to normal | cost falls as the cache improves; routes don't change |
| Cascading failure | Mumbai Server down, then Pune x2.4 | several reroutes and Origin fallback together |
| Demand beyond total capacity | Pune + Mumbai servers down, all regions x1.45 (~17,400 req/s > 15,500 reachable) | **maximum flow**: MCMF delivers exactly the max flow (= Edmonds-Karp), the rest is unserved |

**Stress mode** plays the scenarios back to back (starting each one at its event) with noisier traffic.
**Manual events** (fail/recover a server, demand spike, link congestion) are layered on top of whatever scenario is running.

---

## 4. Route-stability rule ("avoid unnecessary route changes")

Changing routes has a real cost in a CDN (new connections, a cold cache on the new server), so the router does not
switch routes just to save a tiny amount.

* **Hard change** - a server failed or recovered, a link's congestion changed, or the algorithm changed:
  the router always re-optimises on the full network.
* **Otherwise** the C++ engine is run twice on the same inputs:
  * `optimal` - Min-Cost Max-Flow on the full network
  * `held` - Min-Cost Max-Flow restricted to the routes already in use (Origin is always allowed)

  If `held cost <= optimal cost x 1.03`, the routes are kept and only the volumes on them change.
  Otherwise the router switches to the optimal routes.

Both costs come from the engine, so the 3 % gap shown in the explanation is real. Example from the Mumbai surge:
at tick 7 the gap is 2.44 % (routes kept); at tick 8 it jumps to 24 % and the router opens Mumbai -> Pune Server.

Decision labels:

| Label | Meaning |
|---|---|
| Initial plan | first tick |
| Routes kept | same routes, volumes adjusted (gap below 3 %) |
| Rerouted | the set of routes in use changed (including Origin starting or stopping) |
| Re-optimised | full re-optimisation after a hard change, but it chose the same routes |

**Auto-pause** (toolbar toggle) pauses the simulation on every "Rerouted" tick, so you can inspect that exact decision.

---

## 5. Cost model (same in C++ and in the explanations)

Region -> server link: `C = 1.0 x latency_ms + 1.5 x bandwidth_price + (1 - hit_ratio) x 20`

Server -> sink: 4 load bands of 25 % capacity each, costing **0, 6, 15, 60** per request. This convex cost makes the
next request on a busy server more expensive, so MCMF spreads load before a server gets hot.

Origin: `1.0 x 100 + 1.5 x 5 + 1 x 20` (always a cache miss) `+ 50` origin compute = **177.5** per request, which is more
than any edge path, so Origin is used only when edge links or servers are full.

The Origin's capacity is **finite: 6,000 req/s** (Origin -> Sink edge). So the network can carry at most
"reachable edge capacity + 6,000". If demand is larger, the successive-shortest-path loop stops when no augmenting
path is left: the delivered flow is the **maximum flow** (max-flow = min-cut) and the rest is reported as unserved.

---

## 6. Live API

| Endpoint | Purpose |
|---|---|
| `WS /ws/live` | tick stream; send `{"action": ...}`: `start`, `pause`, `resume`, `reset`, `step`, `set_mode`, `set_speed`, `set_strategy`, `set_scenario`, `set_auto_pause` |
| `GET /api/live/scenarios` | list scenarios |
| `POST /api/live/scenario` | `{"scenario": "server_outage"}` - restart that scenario |
| `POST /api/live/inject` | `{"event_type": "server_failure" \| "server_recovery" \| "traffic_spike" \| "congestion" \| "clear_events", "target": ..., "value": ...}` |
| `POST /api/live/config` | `{"mode", "speed", "strategy", "auto_pause"}` |
| `POST /api/live/step` | advance one tick and stay paused |
| `GET /api/inspector/history` | recent ticks with decision and headline |
| `GET /api/inspector/snapshot/{tick}` / `latest` | frozen snapshot + full C++ trace |
| `GET /api/inspector/benchmark?tick=` | all algorithms on that snapshot |
