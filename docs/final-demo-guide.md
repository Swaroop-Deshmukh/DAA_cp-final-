# Adaptive CDN Router - Demo Guide

A 10-15 minute script for presenting the project. Each step says what to click, what will happen,
and what to say.

---

## 0. Launch

Before starting, check the status pills in the top bar: **Stream** (live data), **C++ engine** (routing binary found)
and the freshness indicator should all be green; the **Correctness checks** panel on the Live page should show ✓
for every check.


```powershell
.\start.bat
# or
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/`. The simulation starts by itself in **Normal day**.

Optional proof that the engine is correct: `.\cpp-engine\build\Release\cdn_router.exe` runs 64 self-checks of the algorithms
(all should pass), and `python -m pytest backend/tests -q` runs the backend tests.

---

## 1. The problem (~1 min)

**Show:** the network canvas. Source S on the left (all users), 5 regions, 4 edge servers with load rings,
the Origin Server below them, Sink T on the right. Line width = traffic on that route.

**Say:** "Users in 5 cities send requests every second. Each server has limited capacity, each link has limited
bandwidth and a latency. We must decide how many requests from each city go to each server so that everything is
served at the lowest total cost. Drawn like this - S to regions to servers to T - it is exactly a
**Min-Cost Max-Flow** problem."

Point at: the sidebar card *How the router decides*, the KPI tiles, and the table *Where each region's traffic goes*.

---

## 2. Stability under normal traffic (~1 min)

**Show:** the headline above the graph says **Routes kept**, and the *Decision trace* in the sidebar collapses these
into "Routes kept for N ticks".

**Say:** "Demand changes by 1-2 % each second. Every tick the C++ engine computes the best plan *and* the best plan
that keeps the current routes. If keeping the routes costs at most 3 % more, we keep them - changing routes for a
tiny saving would cause unnecessary churn."

---

## 3. Server outage and recovery (~3 min)  <- main demo

1. Switch on **Auto-pause** (toolbar under the graph).
2. Scenario: **Server outage and recovery (Delhi)** -> **Run**.
3. After ~4 ticks Delhi Server fails and the simulation **pauses by itself**. The card turns amber
   ("PAUSED AT TICK #n") and the sidebar shows a short summary with **Open inspector →**. Click it: the
   **Inspect decision** page opens for that exact tick (its own URL, e.g. `#/inspect/14`).

**Show:** Delhi Server is red ("FAILED · capacity 0"); Delhi's traffic now flows to Mumbai Server and Pune Server.
On the Inspect page read the **Decision** tab:

* *What changed:* Delhi Server failed (4,500 -> 0 req/s).
* *What did the router do:* stopped using Delhi Server, started using Mumbai and Pune servers (with volumes).
* *Why:* a failed server's edges get capacity 0 in the flow graph, so Dijkstra cannot find paths through it;
  the new routes are the next cheapest (link costs shown).
* *Result:* cost and latency before -> after, and nothing dropped.

4. Walk through the algorithm (next section), then press **Back to live** (it resumes the simulation). At scenario tick 20 Delhi recovers,
   it pauses again, and traffic moves back because the local route is cheapest again.

You can also press **Inspect** in the toolbar, or click any line in the *Decision trace*, to pause and
open the Inspect page for that tick. **‹ Older / Newer ›** move between recorded ticks.

---

## 4. Inside the algorithm (~4 min)

On the Inspect page use the player under the graph (**⏮ ‹ Prev ▶ Play Next › ⏭**, the slider, or the arrow keys).
The graph shows that step of the real C++ run: edges show `flow / capacity`, the chosen path is highlighted, and
nodes show Dijkstra distances (`d = ...`) or potentials (`π = ...`). The **Algorithm steps** tab explains the step.

1. **Graph init** - S -> regions (capacity = demand) -> servers (capacity = link bandwidth, cost = link cost)
   -> T (4 load bands per server), plus the Origin fallback. Every edge has a reverse edge (capacity 0, cost -c).
2. **Path search** - Dijkstra finds the cheapest S -> T path using reduced costs `c'(u,v) = c(u,v) + π(u) - π(v)`,
   which are never negative, so Dijkstra is valid even with reverse edges.
3. **Flow augment** - pushes the bottleneck amount along that path; the result table shows every edge's flow and
   remaining room before -> after, with the bottleneck edge marked.
4. **Potential update** - `π(v) += d(v)` keeps all reduced costs >= 0 for the next search.
5. Repeat until all demand is routed -> **termination** with the total cost.

Every step answers the four viva questions: what is happening, why it is needed, the result, what happens next.

**Best moment for reverse edges:** run **Network congestion (Pune link)** with auto-pause on. Around step 29-30 the
path is `S -> Hyderabad -> Pune Server -> Mumbai -> Mumbai Server -> T`; the Pune Server -> Mumbai segment is drawn
in amber: the algorithm *undoes* part of an earlier choice so Hyderabad can use Pune Server.

The **Route costs** tab shows, for each region, the cost formula of every possible destination at this instant, and
the **Terms** tab explains every term using this instant's numbers.

Optional: in **Algorithm steps** choose *Greedy Cost* under "Run this instant with" to replay the same instant with a
baseline and see its (higher) cost.

---

## 5. Compare algorithms (~2 min)

Press **Compare algorithms** on the Inspect page (or use the top bar): all algorithms run on that same tick.

**Say:** "All algorithms get exactly the same input. MCMF has the lowest cost. Greedy and Nearest Server fill the
closest server first and overload it (see *Busiest server*). Round Robin ignores distance, so latency is high.
Edmonds-Karp maximises flow but ignores cost, so it is the most expensive."

---

## 6. More scenarios (pick 1-2 if time allows)

| Scenario | What to point at |
|---|---|
| Network congestion (Pune link) | Pune -> Pune Server turns amber (+35 ms). Its cost rises from 9.5 to 44.5, so Pune users move to Mumbai Server. The server did *not* fail - the path just became expensive. |
| Regional demand surge (Mumbai) | First "Routes kept" with a growing gap (e.g. 2.4 %), then "Rerouted" once the gap passes 3 %: Mumbai Server enters its expensive 75-100 % load band, so part of Mumbai goes to Pune Server. |
| Edge capacity exhausted | Demand passes 20,500 req/s and the Origin Server turns red: "Edge capacity is exhausted: X req/s spill over to the Origin Server". Origin costs 177.5 per request, so it is used only for the overflow. |
| Cache purge and warm-up | Cost jumps by ~60 % when the cache is purged, then falls as the hit ratio climbs; routes stay the same because every route's cost changes by the same amount. |
| Cascading failure | Mumbai Server down + Pune surge: several reroutes and Origin fallback at once. |
| Demand beyond total capacity | **The max-flow demo.** Pune + Mumbai servers fail and demand rises to ~17,400 req/s, but only 15,500 req/s can be carried (Delhi 4,500 + Bangalore 5,000 + Origin 6,000). Source S shows "X unserved", Origin shows "6,000 / 6,000 · FULL", the check *Maximum flow delivered* is ✓. On **Compare algorithms** every algorithm delivers the same 15,500 (MAX badge = Edmonds-Karp's maximum) and MCMF is the cheapest of them. |

You can also inject events by hand with **Inject event** (toolbar): fail / recover a server, spike a region x2,
add +35 ms congestion, or clear all injected events.

---

## 7. Likely questions

**Why Min-Cost Max-Flow and not just shortest path?**
Shortest path sends each region to its cheapest server independently and ignores capacity. MCMF decides for all
regions together, respects every capacity, and finds the cheapest way to deliver *all* traffic.

**Why Johnson potentials?**
Reverse edges have negative cost, and Dijkstra fails with negative edges. With potentials the reduced costs are
non-negative, so Dijkstra (O(E log V) per search) can be used instead of Bellman-Ford (O(VE)).

**Why the reverse edges?**
They let a later augmenting path "undo" part of an earlier choice. Greedy algorithms can't do this, which is why
they end up more expensive.

**Complexity?**
Successive Shortest Path runs one Dijkstra per augmenting path: O(F x E log V) in the worst case, where F is the
number of augmentations. Here a solve takes a few hundred microseconds (the C++ solve time is shown on the dashboard).

**Where does the "Max-Flow" part matter if traffic is usually all delivered?**
When demand exceeds what the network can carry. The Origin has a finite capacity (6,000 req/s), so in *Demand beyond
total capacity* only 15,500 of ~17,400 req/s can be delivered. MCMF stops when no augmenting path is left, which
means the delivered flow is the maximum flow (max-flow = min-cut; it equals Edmonds-Karp's result), and among all
maximum flows it picks the cheapest. The C++ self-test checks this exact case (15,500 delivered, 1,900 unserved).

**What are the load bands?**
Each server's capacity is split into 4 parts with increasing cost (0, 6, 15, 60). This is a convex cost: the busier
a server is, the more the next request costs, so MCMF spreads load instead of filling one server to 100 %.

**How do you avoid flapping routes?**
The route-stability rule: keep current routes unless the optimal plan is more than 3 % cheaper, but always
re-optimise immediately after a failure, recovery or congestion change.

**Is the data real?**
The traffic is simulated, but every routing number on screen is the C++ engine's actual output for that tick,
and the Inspector re-runs the engine on the frozen inputs and checks that it gets the same result.
