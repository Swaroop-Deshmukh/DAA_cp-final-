# Worked Example: One Real Routing Decision, Step by Step

Every number on this page was produced by the C++ engine for one exact instant. To reproduce it:

```powershell
.\cpp-engine\build\Release\cdn_router.exe --api inspect-trace "Min-Cost Max-Flow" 2500 3500 2000 2500 1500 none "Pune:Pune Server:35" none true
```

(or on the dashboard: scenario **Network congestion (Pune link)** with Auto-pause on, then **Inspect**; the live
version has slightly different demands because of the simulated noise.)

---

## 1. The instant

| Region | Demand (req/s) |
|---|---|
| Pune | 2,500 |
| Mumbai | 3,500 |
| Delhi | 2,000 |
| Bangalore | 2,500 |
| Hyderabad | 1,500 |
| **Total** | **12,000** |

Edge servers: Pune 5,000 · Mumbai 6,000 · Delhi 4,500 · Bangalore 5,000 req/s (all healthy).
Origin: 6,000 req/s. **Event:** the Pune → Pune Server link is congested, +35 ms (5 ms → 40 ms).

---

## 2. Which metrics are used, and how

MCMF minimises **one number - total cost** - but that number and the limits are built from all the metrics:

| Metric | Where it enters the algorithm |
|---|---|
| Latency (incl. congestion) | edge **cost**: 1.0 × latency (ms) |
| Bandwidth price | edge **cost**: 1.5 × price |
| Cache hit ratio | edge **cost**: (1 − hit ratio) × 20 (cache-miss penalty) |
| Server load | **cost** of the 4 load bands: 0 / 6 / 15 / 60 per request (busier = dearer) |
| Link bandwidth | edge **capacity** (region → server) |
| Server capacity | **capacity** of the 4 band edges (25 % each) |
| Server failure | **capacity 0** on all its edges |
| Origin | cost 177.5 per request, **capacity** 6,000 |
| Demand | **capacity** of S → region |

Two route costs at this instant:

* Pune → Pune Server: `1.0 × (5 + 35) + 1.5 × 1.0 + (1 − 0.85) × 20 = 44.50` per request (congested)
* Pune → Mumbai Server: `1.0 × 12 + 1.5 × 1.2 + (1 − 0.80) × 20 = 17.80` per request

Latency, utilisation and unserved traffic are also **measured and reported** after the decision; and the
route-stability rule (keep routes unless a plan is > 3 % cheaper) runs on top of the costs.

---

## 3. The flow network the engine builds

```
            capacity = demand        capacity = link bandwidth        4 bands, 25 % each
  S ───────────────────► region ───────────────────────► server ─────────────────────► T
          cost 0                 cost = link cost              cost 0 / 6 / 15 / 60

  region ──► Origin ──► T        (capacity: region demand, then 6,000; cost 127.5 + 50)
```

12 nodes (S, 5 regions, 4 servers, Origin, T), 47 edges, and one **reverse edge** for each (capacity 0, cost −c),
used to undo flow later.

---

## 4. The algorithm: Successive Shortest Path (Min-Cost Max-Flow)

```
flow = 0, π(v) = 0 for all v                      (all costs ≥ 0, so no correction needed)
repeat
    Dijkstra from S on the residual graph with reduced costs c'(u,v) = c(u,v) + π(u) − π(v)
    if T is unreachable: stop                     (flow is maximum)
    b = smallest remaining capacity on the path   (bottleneck; also ≤ demand still waiting)
    push b along the path: forward room −b, reverse room +b
    π(v) = π(v) + dist(v)                         (Johnson: keeps every c' ≥ 0)
until all demand is routed
```

---

## 5. The 13 augmenting paths (real trace)

Costs are per request; "band" is the server load band the request lands in.

| # | Path | Pushed | Cost / req | Total so far | Why it stopped there (bottleneck) |
|---|---|---|---|---|---|
| 1 | S → Mumbai → Mumbai Server → T | 1,500 | 7.50 | 1,500 | Mumbai Server band 1 full (1,500) |
| 2 | S → Bangalore → Bangalore Server → T | 1,250 | 8.90 | 2,750 | Bangalore band 1 full |
| 3 | S → Delhi → Delhi Server → T | 1,125 | 10.50 | 3,875 | Delhi band 1 full |
| 4 | S → Mumbai → Mumbai Server → T | 1,500 | 13.50 (7.50 + 6) | 5,375 | Mumbai band 2 full |
| 5 | S → Bangalore → Bangalore Server → T | 1,250 | 14.90 (8.90 + 6) | 6,625 | Bangalore's demand all routed |
| 6 | S → Delhi → Delhi Server → T | 875 | 16.50 (10.50 + 6) | 7,500 | Delhi's demand all routed |
| 7 | S → Mumbai → Pune Server → T | 500 | 17.80 | 8,000 | Mumbai's demand all routed |
| 8 | S → Hyderabad → Pune Server → T | 750 | 22.10 | 8,750 | Pune Server band 1 full |
| 9 | S → Hyderabad → Pune Server **⇢ Mumbai** → Mumbai Server → T | 500 | 26.80 | 9,250 | the 500 sent in #7 are all undone |
| 10 | S → Hyderabad → Pune Server → T | 250 | 28.10 (22.10 + 6) | 9,500 | Hyderabad's demand all routed |
| 11 | S → Pune → Mumbai Server → T | 1,000 | 32.80 (17.80 + 15) | 10,500 | Mumbai band 3 full |
| 12 | S → Pune → Mumbai Server **⇢ Mumbai** → Pune Server → T | 1,000 | 34.10 | 11,500 | Pune Server band 2 full |
| 13 | S → Pune → Mumbai Server **⇢ Mumbai** → Pune Server **⇢ Hyderabad** → Bangalore Server → T | 500 | 41.55 | **12,000** | Pune's demand all routed - done |

**⇢ = a reverse edge (undo).** Notice the cost per request never decreases (7.50 → 41.55): that is exactly the
property that makes Successive Shortest Path optimal.

### The three "undo" steps explained

* **#9 (26.80):** `22.10 (Hyderabad → Pune Server) − 17.80 (undo Mumbai → Pune Server) + 7.50 (Mumbai → Mumbai Server) + 15 (band 3)`.
  Hyderabad takes the Pune Server space that Mumbai used in #7; those 500 Mumbai requests go back to Mumbai Server.
  It costs 26.80, cheaper than the direct alternative Hyderabad → Pune Server band 2 (22.10 + 6 = 28.10).
* **#12 (34.10):** `17.80 − 7.50 + 17.80 + 6`. Pune takes space on Mumbai Server from Mumbai's own traffic, and those
  Mumbai requests move to Pune Server. This is the **swap**: Pune → Mumbai Server + Mumbai → Pune Server costs 35.60
  per pair instead of 52.00 (44.50 congested + 7.50).
* **#13 (41.55):** two undos in one path: `17.80 − 7.50 + 17.80 − 22.10 + 20.55 + 15`.

A greedy algorithm that decides region by region never revisits a choice, so it cannot make these moves. On this
instant Greedy Cost costs 312,825 pts - 41.5 % more than MCMF (221,075).

---

## 6. The final decision

| Route | Traffic | Cost / req (link) |
|---|---|---|
| Pune → Mumbai Server | 2,500 | 17.80 |
| Mumbai → Mumbai Server | 2,000 | 7.50 |
| Mumbai → Pune Server | 1,500 | 17.80 |
| Delhi → Delhi Server | 2,000 | 10.50 |
| Bangalore → Bangalore Server | 2,500 | 8.90 |
| Hyderabad → Pune Server | 1,000 | 22.10 |
| Hyderabad → Bangalore Server | 500 | 20.55 |

Server loads: Pune 2,500 (50 %) · Mumbai 4,500 (75 %) · Delhi 2,000 (44 %) · Bangalore 3,000 (60 %) · Origin 0.

**Delivered 12,000 / 12,000 req/s, minimum total cost 221,075 pts, average latency 8.67 ms.**
No Pune user uses the congested link, no server goes above 75 %, and the expensive Origin is not needed.
(The result was independently cross-checked with the `networkx` library: same max flow, same min cost.)

Complexity here: V = 12, E = 47 (+47 reverse), F = 13 augmentations → O(F · E log V), a few hundred µs.

---

## 7. When the flow is limited: max-flow = min-cut

Scenario **Demand beyond total capacity**: Pune and Mumbai servers fail, demand ≈ 17,400 req/s.
The cut {Delhi Server → T, Bangalore Server → T, Origin → T} has capacity 4,500 + 5,000 + 6,000 = **15,500**.
SSP stops when T is unreachable; it delivers exactly 15,500 (equal to Edmonds-Karp's max flow) at the lowest cost
among all maximum flows, and reports the rest as unserved.

---

## 8. Syllabus mapping

| Unit | Topic in the syllabus | Where it is in this project |
|---|---|---|
| **V - Network Flows** | flow network, properties (capacity, conservation) | the S → regions → servers → T graph; checked every tick ("flow conservation") |
| | Ford-Fulkerson method | SSP **is** Ford-Fulkerson with the cheapest augmenting path chosen each time; Edmonds-Karp (FF + BFS) is implemented as a separate algorithm |
| | residual graph, reverse edges | every edge has a reverse edge; steps #9, #12, #13 above use them |
| | cuts, max-flow min-cut theorem | *Demand beyond total capacity* scenario (cut = 15,500); Edmonds-Karp computes the min cut |
| | bipartite matching | the region → server layer is a bipartite graph; routing is a capacitated (many-to-many) assignment solved by the same flow reduction used for matching |
| **IV - Greedy** | shortest path (Dijkstra), correctness | Dijkstra runs in every iteration (greedy, priority queue); correct because reduced costs are ≥ 0 |
| | greedy strategy and its limits | Greedy Cost and Nearest Server baselines; the swap above is a concrete counter-example where greedy is not optimal |
| **III - Dynamic Programming** | shortest paths (Bellman-Ford style), shortest paths in DAGs | Bellman-Ford computes initial potentials if any edge cost were negative (not needed here: all costs ≥ 0); the initial network is a layered DAG |
| **I - Analysis** | asymptotic notation, BFS, correctness proofs | O(F · E log V) for SSP, O(V · E²) for Edmonds-Karp (BFS); correctness via the invariant c' ≥ 0; measured solve times |
| **VI - NP-completeness** | modelling with ILP | min-cost flow written as an ILP: minimise Σ cₑ·xₑ subject to 0 ≤ xₑ ≤ uₑ and conservation; its constraint matrix is totally unimodular, so the LP optimum is integral and the problem is in **P**, unlike general ILP (NP-hard) |
| II - Divide & Conquer | - | not used by this project |
