"""
Tests for the routing decision policy, scenarios, explanations and the snapshot benchmark.
They run a private simulation manager (not the app's global one) against the real C++ engine.
"""

import asyncio

from fastapi.testclient import TestClient

from backend.app import app
from backend.services.simulation_manager import ContinuousSimulationManager, MCMF
from backend.services.scenarios import SCENARIOS

client = TestClient(app)


def run_scenario(key, ticks):
    async def go():
        m = ContinuousSimulationManager()
        await m.set_scenario(key)
        for _ in range(ticks - 1):
            await m._step()
        return m
    return asyncio.run(go())


def test_normal_traffic_keeps_routes():
    m = run_scenario("normal", 15)
    actions = [s["decision"]["action"] for s in m.history]
    assert actions[0] == "INITIAL_PLAN"
    # small fluctuations must not cause route changes
    assert all(a == "HOLD" for a in actions[1:]), actions


def test_server_failure_and_recovery_reroute():
    m = run_scenario("server_outage", 24)
    by_phase = {}
    for s in m.history:
        by_phase.setdefault(s["scenario"]["phase"], []).append(s)

    down = by_phase["Delhi Server down"]
    first = down[0]
    assert first["decision"]["action"] == "REROUTE"
    assert first["decision"]["triggers"][0]["type"] == "SERVER_FAILURE"
    # a failed server carries no traffic, and nothing is dropped
    assert all(s["serverLoads"].get("Delhi Server", 0.0) == 0.0 for s in down)
    assert all(s["routing"]["unservedTraffic"] < 1 for s in down)

    back = by_phase["Delhi Server recovered"][0]
    assert back["decision"]["action"] == "REROUTE"
    assert back["serverLoads"]["Delhi Server"] > 0
    assert any("back online" in r for r in back["explanation"]["reasons"])


def test_congestion_reroutes_and_explains_swap():
    m = run_scenario("link_congestion", 6)
    snap = m.history[-2]  # scenario tick 4: congestion starts
    assert snap["scenario"]["phase"] == "Pune link congested"
    assert snap["decision"]["action"] == "REROUTE"
    routes = {(r["server"]) for r in snap["region_routes"]["Pune"]}
    assert "Pune Server" not in routes
    assert any(r.startswith("Swap found by MCMF") for r in snap["explanation"]["reasons"])


def test_capacity_exhaustion_uses_origin_only_when_edge_is_full():
    m = run_scenario("capacity_exhaustion", 20)
    for s in m.history:
        origin = s["routing"]["originTrafficRouted"]
        edge = s["routing"]["edgeTrafficRouted"]
        if origin >= 1:
            assert edge >= 20500 - 1  # all edge capacity is used before Origin
    assert max(s["routing"]["originTrafficRouted"] for s in m.history) > 1000


def test_hold_gap_is_below_threshold_and_matches_engine():
    m = run_scenario("flash_crowd", 12)
    for s in m.history:
        hc = s["decision"]["hold_check"]
        if s["decision"]["action"] == "HOLD":
            assert hc["kept"] and hc["gap_pct"] <= hc["threshold_pct"]
            assert abs(hc["held_cost"] - s["total_cost"]) < 0.01
        if hc and not hc["kept"]:
            assert hc["gap_pct"] > hc["threshold_pct"]


def test_scenarios_endpoint_lists_all():
    res = client.get("/api/live/scenarios")
    assert res.status_code == 200
    assert {s["key"] for s in res.json()} == set(SCENARIOS)
    assert client.post("/api/live/scenario", json={"scenario": "nope"}).status_code == 422


def test_trace_reproduces_snapshot_and_benchmark_mcmf_is_cheapest():
    client.post("/api/live/reset")
    client.post("/api/live/scenario", json={"scenario": "server_outage"})
    for _ in range(5):
        client.post("/api/live/step")
    latest = client.get("/api/inspector/latest").json()
    assert latest["snapshot"]["trace_consistent"] is True
    assert latest["trace"]["totalSteps"] > 0

    bench = client.get(f"/api/inspector/benchmark?tick={latest['snapshot']['tick']}").json()
    costs = {r["strategy"]: r["total_cost"] for r in bench["results"]}
    assert costs[MCMF] <= min(costs.values()) + 0.01
    # all algorithms saw the same demand and delivered all of it
    assert all(abs(r["delivered"] - bench["total_demand"]) < 1 for r in bench["results"])


def test_beyond_capacity_delivers_maximum_flow():
    """Demand above edge + Origin capacity: MCMF must deliver exactly the maximum flow, the rest is unserved."""
    m = run_scenario("beyond_capacity", 20)
    peak = [s for s in m.history if s["routing"]["unservedTraffic"] >= 1]
    assert peak, "the scenario must reach unserved traffic"
    for s in peak:
        r = s["routing"]
        # Pune + Mumbai down: Delhi 4,500 + Bangalore 5,000 + Origin 6,000 = 15,500 req/s is the max flow
        assert abs(r["totalTrafficRouted"] - 15500.0) < 1
        assert abs(r["originTrafficRouted"] - 6000.0) < 1
        assert abs(r["unservedTraffic"] - (s["total_demand"] - 15500.0)) < 1
        assert "maximum flow" in s["explanation"]["headline"]
    first = peak[0]
    assert "Capacity exceeded" in first["explanation"]["headline"]
    assert any("MAXIMUM flow" in x for x in first["explanation"]["reasons"])


def test_benchmark_max_flow_matches_edmonds_karp():
    async def go():
        m = ContinuousSimulationManager()
        await m.set_scenario("beyond_capacity")
        for _ in range(17):
            await m._step()
        return await m.benchmark_snapshot(None)
    b = asyncio.run(go())
    rows = {r["strategy"]: r for r in b["results"]}
    assert b["total_demand"] > 15500
    # MCMF delivers exactly the maximum flow found by Edmonds-Karp, at lower (or equal) cost
    assert abs(rows[MCMF]["delivered"] - rows["Edmonds-Karp"]["delivered"]) < 1
    assert rows[MCMF]["total_cost"] <= rows["Edmonds-Karp"]["total_cost"] + 0.01
    # no algorithm may exceed the finite Origin capacity or deliver more than the max flow
    for r in rows.values():
        assert r["origin_served"] <= 6000.0 + 1
        assert r["delivered"] <= rows["Edmonds-Karp"]["delivered"] + 1
        assert 0 <= r["edge_capacity_used_pct"] <= 100.0 + 1e-6
