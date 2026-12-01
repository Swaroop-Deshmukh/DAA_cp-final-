"""
Routing decision policy + plain-language explanation.

Policy (applied every tick, Min-Cost Max-Flow only):

  1. Detect what changed since the last tick (server failed/recovered, link congestion,
     cache hit ratio, demand, algorithm).
  2. A *hard* change (server failure/recovery, congestion change, new algorithm, first tick)
     always triggers a full re-optimisation.
  3. Otherwise the engine is run twice on the same inputs:
       - optimal : MCMF on the full network (best possible routes)
       - held    : MCMF restricted to the routes already in use (+ Origin)
     If held cost <= optimal cost * (1 + HOLD_COST_GAP) the current routes are kept
     ("HOLD") and only the volumes on them change. Otherwise the router switches routes.

  Switching routes has a real-world price (connections re-established, caches cold on the
  new server), so a small saving is not worth a route change. This is the "avoid
  unnecessary route changes" rule, and both costs come from the C++ engine.

Everything in the explanation is computed from the engine's actual allocations and the
same cost formula the engine uses; nothing is invented.
"""

from typing import Any, Dict, List, Optional, Tuple

from backend.services.network_spec import (
    EDGE_SERVERS, ORIGIN, ORIGIN_CAPACITY, REGIONS, SERVERS_SPEC, LINKS_SPEC, SERVER_BAND_COSTS,
    link_unit_cost, origin_path_unit_cost,
)

HOLD_COST_GAP = 0.03        # keep current routes if they cost at most 3 % more than optimal
ROUTE_MIN_FLOW = 1.0        # a route "exists" if it carries at least 1 req/s
DEMAND_NOTE_PCT = 0.08      # mention a region's demand change if it moved >= 8 %
VOLUME_NOTE = 100.0         # mention a volume shift on a kept route if >= 100 req/s

Route = Tuple[str, str]     # (region, server or "Origin Server")


# --------------------------------------------------------------------------- #
# Helpers over engine output
# --------------------------------------------------------------------------- #
def route_flows(routing: Dict[str, Any]) -> Dict[Route, float]:
    """Region -> Server/Origin flows from the engine's allocations."""
    out: Dict[Route, float] = {}
    for a in (routing or {}).get("allocations", []):
        frm, to, flow = a.get("from"), a.get("to"), float(a.get("flow", 0.0))
        if frm in REGIONS and (to in EDGE_SERVERS or to == ORIGIN):
            out[(frm, to)] = out.get((frm, to), 0.0) + flow
    return out


def active_routes(routing: Dict[str, Any]) -> List[Route]:
    return sorted(r for r, f in route_flows(routing).items() if f >= ROUTE_MIN_FLOW)


def allowed_routes_spec(routes: List[Route]) -> str:
    """Encode edge routes for the C++ 'allowed routes' argument (Origin is always allowed)."""
    edge = [f"{r}>{s}" for r, s in routes if s != ORIGIN]
    return "|".join(edge) if edge else "none-allowed"


def congestion_to_spec(congestion: Dict[Route, float]) -> str:
    items = [f"{r}:{s}:{d:.1f}" for (r, s), d in sorted(congestion.items()) if d > 0]
    return ";".join(items) if items else "none"


def parse_congestion_spec(spec: Optional[str]) -> Dict[Route, float]:
    out: Dict[Route, float] = {}
    if not spec or spec == "none":
        return out
    for entry in spec.split(";"):
        parts = entry.split(":")
        if len(parts) >= 3:
            try:
                out[(parts[0], parts[1])] = float(parts[2])
            except ValueError:
                continue
    return out


def region_route_table(routing: Dict[str, Any], demands: Dict[str, float],
                       congestion: Dict[Route, float], cache_override: Optional[float]) -> Dict[str, List[Dict]]:
    """Per region: which servers serve it, how much, at what link cost and latency."""
    flows = route_flows(routing)
    table: Dict[str, List[Dict]] = {}
    for region in REGIONS:
        rows = []
        demand = demands.get(region, 0.0)
        for (reg, srv), f in sorted(flows.items(), key=lambda kv: -kv[1]):
            if reg != region or f < ROUTE_MIN_FLOW:
                continue
            delay = congestion.get((reg, srv), 0.0)
            rows.append({
                "server": srv,
                "flow": round(f, 1),
                "share_pct": round(100.0 * f / demand, 1) if demand > 0 else 0.0,
                "link_unit_cost": link_unit_cost(reg, srv, delay, cache_override),
                "latency_ms": LINKS_SPEC[(reg, srv)]["base_latency"] + delay,
                "is_origin": srv == ORIGIN,
            })
        table[region] = rows
    return table


def regional_latency(routing: Dict[str, Any], congestion: Dict[Route, float]) -> Dict[str, float]:
    """Traffic-weighted latency seen by each region's users (ms)."""
    flows = route_flows(routing)
    out = {}
    for region in REGIONS:
        tot = sum(f for (r, _), f in flows.items() if r == region)
        if tot <= 0:
            out[region] = 0.0
            continue
        w = sum(f * (LINKS_SPEC[(r, s)]["base_latency"] + congestion.get((r, s), 0.0))
                for (r, s), f in flows.items() if r == region)
        out[region] = round(w / tot, 2)
    return out


def _band_cost_at(load: float, capacity: float) -> float:
    """Marginal server cost for the next request at this load (the 4 load bands)."""
    if capacity <= 0:
        return 0.0
    idx = min(3, int(load / (capacity / 4.0) + 1e-9))
    return SERVER_BAND_COSTS[idx]


# --------------------------------------------------------------------------- #
# Change detection
# --------------------------------------------------------------------------- #
def detect_changes(prev: Optional[Dict[str, Any]], cur: Dict[str, Any],
                   last_plan_demands: Optional[Dict[str, float]]) -> Dict[str, Any]:
    """
    prev/cur are input dicts: {demands, failed, congestion (dict), cache_override, strategy}.
    Returns hard triggers (force re-optimisation) and soft notes (just reported).
    """
    hard: List[Dict[str, str]] = []
    notes: List[Dict[str, str]] = []

    if prev is None:
        hard.append({"type": "INITIAL_PLAN", "text": "First routing plan of this run."})
        return {"hard": hard, "notes": notes}

    if prev["strategy"] != cur["strategy"]:
        hard.append({"type": "STRATEGY_CHANGE",
                     "text": f"Routing algorithm changed from {prev['strategy']} to {cur['strategy']}."})

    for s in sorted(set(cur["failed"]) - set(prev["failed"])):
        cap = SERVERS_SPEC[s]["capacity"]
        hard.append({"type": "SERVER_FAILURE", "text": f"{s} failed (capacity {cap:,.0f} -> 0 req/s)."})
    for s in sorted(set(prev["failed"]) - set(cur["failed"])):
        cap = SERVERS_SPEC[s]["capacity"]
        hard.append({"type": "SERVER_RECOVERY", "text": f"{s} recovered (capacity 0 -> {cap:,.0f} req/s)."})

    pc, cc = prev["congestion"], cur["congestion"]
    for link in sorted(set(pc) | set(cc)):
        before, after = pc.get(link, 0.0), cc.get(link, 0.0)
        if abs(before - after) < 0.5:
            continue
        base = LINKS_SPEC[link]["base_latency"]
        r, s = link
        if before == 0:
            kind, verb = "CONGESTION", "became congested"
        elif after == 0:
            kind, verb = "CONGESTION_CLEARED", "is no longer congested"
        else:
            kind, verb = "CONGESTION", "congestion changed"
        hard.append({"type": kind,
                     "text": f"{r} -> {s} link {verb}: latency {base + before:.0f} ms -> {base + after:.0f} ms."})

    if prev["cache_override"] != cur["cache_override"]:
        def fmt(v):
            return "normal per-link values" if v is None else f"{v * 100:.0f} %"
        notes.append({"type": "CACHE_CHANGE",
                      "text": f"Cache hit ratio changed: {fmt(prev['cache_override'])} -> {fmt(cur['cache_override'])}."})

    ref = last_plan_demands or prev["demands"]
    for r in REGIONS:
        a, b = ref.get(r, 0.0), cur["demands"].get(r, 0.0)
        if a > 0 and abs(b - a) / a >= DEMAND_NOTE_PCT:
            notes.append({"type": "DEMAND_SURGE" if b > a else "DEMAND_DROP",
                          "magnitude": abs(b - a),
                          "text": f"{r} demand {a:,.0f} -> {b:,.0f} req/s ({(b - a) / a * 100:+.0f} %) since the last route change."})
    # cache note first, then the biggest demand changes
    notes.sort(key=lambda n: -n.get("magnitude", float("inf")))
    return {"hard": hard, "notes": notes}


# --------------------------------------------------------------------------- #
# Explanation
# --------------------------------------------------------------------------- #
def _why_route_removed(region: str, server: str, cur_in: Dict, prev_in: Optional[Dict], routing: Optional[Dict] = None) -> str:
    if server in cur_in["failed"]:
        return (f"{server} is offline, so its edges have capacity 0 in the flow graph - "
                f"Dijkstra can no longer find a path through it.")
    delay = cur_in["congestion"].get((region, server), 0.0)
    old_delay = (prev_in or {}).get("congestion", {}).get((region, server), 0.0)
    if delay > old_delay:
        before = link_unit_cost(region, server, old_delay, cur_in["cache_override"])
        after = link_unit_cost(region, server, delay, cur_in["cache_override"])
        return (f"{region} -> {server} now costs {after:.2f} pts/req instead of {before:.2f} "
                f"(+{delay:.0f} ms delay x alpha=1), so cheaper paths exist.")
    if server == ORIGIN:
        origin_now = (routing or {}).get("originTrafficRouted", 0.0)
        if origin_now >= ORIGIN_CAPACITY - 1:
            return (f"The Origin is full ({ORIGIN_CAPACITY:,.0f} req/s), so its limited capacity went to other regions' traffic: "
                    f"MCMF shares the Origin in the way that keeps the total cost lowest.")
        return "Edge servers have room again, and every edge path is cheaper than Origin."
    local = f"{region} Server"
    h = cur_in["cache_override"]
    old_cost = link_unit_cost(region, server, delay, h)
    if local in EDGE_SERVERS and local != server and prev_in:
        llc = link_unit_cost(region, local, cur_in["congestion"].get((region, local), 0.0), h)
        if local in prev_in["failed"] and local not in cur_in["failed"]:
            return (f"{local} is back online. {region} -> {local} costs {llc:.2f} pts/req, "
                    f"cheaper than {old_cost:.2f} via {server}, so traffic returns to the local server.")
        if prev_in["congestion"].get((region, local), 0.0) > cur_in["congestion"].get((region, local), 0.0):
            return (f"The local link is no longer congested: {region} -> {local} costs {llc:.2f} pts/req again, "
                    f"cheaper than {old_cost:.2f} via {server}.")
    return "Other routes became cheaper for this region at the new traffic levels."


def _why_route_added(region: str, server: str, cur_in: Dict, routing: Dict) -> str:
    loads = routing.get("serverLoads", {})
    if server == ORIGIN:
        oc = origin_path_unit_cost(region)
        return (f"Origin costs {oc:.2f} pts/req ({link_unit_cost(region, ORIGIN):.2f} link + 50 origin), "
                f"more than any edge path, so MCMF uses it only for traffic no edge server can take "
                f"(their links or capacity are full). Origin itself can take at most {ORIGIN_CAPACITY:,.0f} req/s.")
    delay = cur_in["congestion"].get((region, server), 0.0)
    lc = link_unit_cost(region, server, delay, cur_in["cache_override"])
    text = f"{region} -> {server} costs {lc:.2f} pts/req on the link."
    local = f"{region} Server"
    if local in EDGE_SERVERS and local != server:
        if local in cur_in["failed"]:
            text += f" The local server ({local}) is offline."
        else:
            ld = cur_in["congestion"].get((region, local), 0.0)
            llc = link_unit_cost(region, local, ld, cur_in["cache_override"])
            bw = LINKS_SPEC[(region, local)]["bw_capacity"]
            local_flow = route_flows(routing).get((region, local), 0.0)
            local_load = loads.get(local, 0.0)
            local_cap = SERVERS_SPEC[local]["capacity"]
            if local_flow >= bw - 1:
                text += f" The local link {region} -> {local} is full ({bw:,.0f} req/s)."
            elif ld > 0:
                text += f" The local link is congested and now costs {llc:.2f} pts/req."
            elif local_load >= 0.75 * local_cap - 1:
                text += (f" {local} is at {local_load / local_cap * 100:.0f} % load; above 75 % every extra request "
                         f"costs +60 (load band 4), so it is cheaper to send this part elsewhere.")
    return text


def _find_swaps(added: Dict[str, List[str]], flows: Dict[Route, float], cur_in: Dict) -> List[str]:
    """Region A moved onto B's local server while B moved onto A's: explain why the exchange is cheaper."""
    out = []
    regions = list(added)
    for i, a in enumerate(regions):
        for b in regions[i + 1:]:
            sa, sb = f"{a} Server", f"{b} Server"
            if sb in added[a] and sa in added[b]:
                c = cur_in["congestion"]
                h = cur_in["cache_override"]
                swap = link_unit_cost(a, sb, c.get((a, sb), 0.0), h) + link_unit_cost(b, sa, c.get((b, sa), 0.0), h)
                direct = link_unit_cost(a, sa, c.get((a, sa), 0.0), h) + link_unit_cost(b, sb, c.get((b, sb), 0.0), h)
                out.append(
                    f"Swap found by MCMF: {a} -> {sb} + {b} -> {sa} costs {swap:.2f} pts per pair of requests, "
                    f"while {a} -> {sa} + {b} -> {sb} costs {direct:.2f}. Both servers carry the same load either way, "
                    f"so exchanging the traffic saves {direct - swap:.2f} pts per pair. A greedy per-region choice cannot "
                    f"find this; MCMF does because it optimises all regions together (reverse edges let it undo earlier choices).")
    return out


def build_explanation(*, action: str, strategy: str, changes: Dict[str, Any],
                      prev_in: Optional[Dict], cur_in: Dict,
                      prev_routing: Optional[Dict], routing: Dict,
                      hold_check: Optional[Dict]) -> Dict[str, Any]:
    before = route_flows(prev_routing) if prev_routing else {}
    after = route_flows(routing)

    # --- what the router did ------------------------------------------------
    actions: List[str] = []
    reasons: List[str] = []
    moved_total = 0.0
    added_by_region: Dict[str, List[str]] = {}
    for region in REGIONS:
        old = {s: f for (r, s), f in before.items() if r == region and f >= ROUTE_MIN_FLOW}
        new = {s: f for (r, s), f in after.items() if r == region and f >= ROUTE_MIN_FLOW}
        removed = [s for s in old if s not in new]
        added = [s for s in new if s not in old]
        if prev_routing is not None and (removed or added):
            parts = [f"stopped using {s} ({old[s]:,.0f} req/s)" for s in removed]
            parts += [f"started using {s} ({new[s]:,.0f} req/s)" for s in added]
            actions.append(f"{region}: " + "; ".join(parts) + ".")
            moved_total += sum(old[s] for s in removed)
            for s in removed:
                reasons.append(f"{region} left {s}: " + _why_route_removed(region, s, cur_in, prev_in, routing))
            added_by_region[region] = added
            for s in added:
                reasons.append(f"{region} uses {s}: " + _why_route_added(region, s, cur_in, routing))
        else:
            for s in new:
                if s in old and abs(new[s] - old[s]) >= VOLUME_NOTE:
                    actions.append(f"{region} -> {s}: {old[s]:,.0f} -> {new[s]:,.0f} req/s (same route, volume adjusted).")

    reasons.extend(_find_swaps(added_by_region, after, cur_in))

    # regions whose demand could not be fully served (only when demand exceeds the maximum flow)
    for region in REGIONS:
        out_flow = sum(f for (r, _), f in after.items() if r == region)
        short = cur_in["demands"].get(region, 0.0) - out_flow
        if short >= 1:
            actions.append(f"{region}: {short:,.0f} of {cur_in['demands'][region]:,.0f} req/s could not be served (no capacity left anywhere).")

    # --- why (policy level) -------------------------------------------------
    if action == "HOLD" and hold_check:
        reasons.insert(0, (
            f"No server or link changed. Keeping the current routes costs {hold_check['held_cost']:,.0f} pts, "
            f"the best possible plan costs {hold_check['optimal_cost']:,.0f} pts (gap {hold_check['gap_pct']:.2f} %). "
            f"That is below the {hold_check['threshold_pct']:.0f} % threshold, so routes are kept and only volumes change."))
    elif hold_check and hold_check.get("kept"):
        reasons.insert(0, (
            f"Re-optimising over all routes would save only {hold_check['gap_pct']:.2f} % "
            f"(threshold {hold_check['threshold_pct']:.0f} %), so no new edge routes were opened. "
            f"The route change above is forced by capacity: the Origin fallback route is always available."))
    elif hold_check and not hold_check.get("kept"):
        reasons.insert(0, (
            f"Keeping the old routes would cost {hold_check['held_cost']:,.0f} pts, but the best plan costs "
            f"{hold_check['optimal_cost']:,.0f} pts ({hold_check['gap_pct']:.1f} % more than optimal, threshold "
            f"{hold_check['threshold_pct']:.0f} %). The saving is worth a route change."))
    elif changes["hard"] and action != "INITIAL_PLAN":
        reasons.insert(0, "A server or link changed, so the router rebuilt the flow graph and ran MCMF again from scratch.")
    if any(n["type"] == "CACHE_CHANGE" for n in changes["notes"]):
        reasons.append("The cache hit ratio is applied to every edge link, so each edge route's cost changes by the same "
                       "(1-H) x 20 miss penalty. The ranking of routes stays the same; only the total cost moves.")
    if strategy != "Min-Cost Max-Flow":
        reasons.append(f"{strategy} is a baseline strategy: it recomputes from scratch every tick and does not "
                       f"look for the global minimum cost.")

    # --- result -------------------------------------------------------------
    results: List[str] = []
    cost, lat = routing.get("totalRoutingCost", 0.0), routing.get("averageLatencyMs", 0.0)
    origin = routing.get("originTrafficRouted", 0.0)
    served = routing.get("totalTrafficRouted", 0.0)
    demand = routing.get("totalTrafficRequested", served)
    if prev_routing:
        pc = prev_routing.get("totalRoutingCost", 0.0)
        pl = prev_routing.get("averageLatencyMs", 0.0)
        po = prev_routing.get("originTrafficRouted", 0.0)
        pct = f" ({(cost - pc) / pc * 100:+.1f} %)" if pc else ""
        results.append(f"Total routing cost: {pc:,.0f} -> {cost:,.0f} pts{pct}.")
        results.append(f"Average latency: {pl:.1f} -> {lat:.1f} ms.")
        if abs(origin - po) >= 1:
            results.append(f"Origin (fallback) traffic: {po:,.0f} -> {origin:,.0f} req/s.")
    else:
        results.append(f"Total routing cost {cost:,.0f} pts, average latency {lat:.1f} ms.")
    unserved = max(0.0, demand - served)
    results.append(f"Served {served:,.0f} of {demand:,.0f} req/s" + (
        f" - {unserved:,.0f} req/s unserved: this is the maximum flow the network can carry." if unserved >= 1 else " - nothing dropped."))
    if unserved >= 1:
        reasons.append(
            f"Demand ({demand:,.0f} req/s) is more than the network can carry: every reachable edge link/server is full and "
            f"the Origin is at its {ORIGIN_CAPACITY:,.0f} req/s capacity. The successive-shortest-path loop stops when no "
            f"augmenting path from S to T is left, so {served:,.0f} req/s is the MAXIMUM flow (max-flow = min-cut), "
            f"and among all maximum flows MCMF picks the cheapest. {unserved:,.0f} req/s cannot be served.")
    if origin >= 1 and not any("Origin" in r for r in results):
        results.append(f"{origin:,.0f} req/s are served by the Origin Server because edge capacity is not enough.")

    # --- headline -----------------------------------------------------------
    prev_origin = prev_routing.get("originTrafficRouted", 0.0) if prev_routing else 0.0
    if changes["hard"]:
        cause = changes["hard"][0]["text"]
    elif changes["notes"]:
        cause = changes["notes"][0]["text"]
    elif hold_check and not hold_check.get("kept"):
        cause = f"Keeping the old routes would cost {hold_check['gap_pct']:.1f} % more than the best plan."
    else:
        prev_total = sum(prev_in["demands"].values()) if prev_in else 0.0
        cur_total = sum(cur_in["demands"].values())
        cause = f"Total demand changed {prev_total:,.0f} -> {cur_total:,.0f} req/s, so the cheapest mix of routes shifted."
    prev_unserved = prev_routing.get("unservedTraffic", 0.0) if prev_routing else 0.0
    if prev_origin < 1 <= origin:
        cause += f" Edge capacity is exhausted: {origin:,.0f} req/s spill over to the Origin Server."
    elif origin < 1 <= prev_origin:
        cause += " All traffic fits on the edge servers again; Origin is no longer used."

    if action == "INITIAL_PLAN":
        headline = f"Initial plan: {served:,.0f} req/s routed at {cost:,.0f} pts."
    elif action == "HOLD":
        if changes["notes"]:
            headline = (f"Routes kept. {changes['notes'][0]['text']} The current routes are still within "
                        f"{HOLD_COST_GAP * 100:.0f} % of the best plan, so only volumes change.")
        else:
            headline = "Routes kept - only small traffic changes; re-routing would save less than the threshold."
    elif action == "REROUTE":
        headline = f"Rerouted: {cause}" + (f" {moved_total:,.0f} req/s moved off old routes." if moved_total >= 1 else "")
    else:  # REOPTIMIZED
        headline = f"Re-optimised: {cause} Same routes, volumes adjusted."

    if unserved >= 1:
        headline += (f" Capacity exceeded: {unserved:,.0f} req/s cannot be served - maximum flow reached."
                     if prev_unserved < 1 else f" {unserved:,.0f} req/s unserved (maximum flow reached).")
    elif prev_unserved >= 1:
        headline += " All demand can be served again."

    return {
        "headline": headline,
        "changes": [c["text"] for c in changes["hard"] + changes["notes"]] or ["Only small demand fluctuations."],
        "actions": actions or ["No route changes."],
        "reasons": reasons,
        "results": results,
    }
