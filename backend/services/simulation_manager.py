"""
Continuous Real-Time Simulation Manager

One tick (default: every 1 s) does the following:
  1. Generate new regional demand (smooth daily wave + small correlated noise).
  2. Apply the active scenario phase (surge / outage / congestion / cache change)
     plus any events the user injected by hand.
  3. Decide how to route (see backend/services/decision.py):
       - hard change (failure, recovery, congestion, new algorithm) -> full MCMF re-optimisation
       - otherwise compare "keep current routes" vs "best possible routes" (both solved by C++)
         and only change routes if that saves more than 3 %.
  4. Record an immutable snapshot (inputs + engine output + explanation) in history so the
     Inspector can freeze and replay exactly this decision.
  5. Stream the tick to all WebSocket clients.
"""

import asyncio
import collections
import time
from typing import Any, Dict, List, Optional, Set, Tuple

from fastapi import WebSocket

from backend.services.cpp_engine import cpp_engine
from backend.services.decision import (
    HOLD_COST_GAP,
    active_routes,
    allowed_routes_spec,
    build_explanation,
    congestion_to_spec,
    detect_changes,
    parse_congestion_spec,
    region_route_table,
    regional_latency,
)
from backend.services.network_spec import (
    BASE_DEMANDS,
    EDGE_SERVERS,
    LINKS_SPEC,
    REGIONS,
    SERVERS_SPEC,
    origin_path_unit_cost,
)
from backend.services.scenarios import SCENARIOS, STRESS_PLAYLIST, TrafficGenerator, list_scenarios

MCMF = "Min-Cost Max-Flow"
ALL_STRATEGIES = [MCMF, "Greedy Cost", "Nearest Server", "Round Robin", "Edmonds-Karp"]
MANUAL_SPIKE_DECAY = 0.93   # an injected spike fades back to normal over ~30 ticks
STRESS_SKIP_LEAD_IN = 4     # stress mode jumps straight to each scenario's event

class ContinuousSimulationManager:
    def __init__(self):
        self.status: str = "stopped"   # "stopped" | "running" | "paused"
        self.mode: str = "normal"      # "normal" (one scenario) | "stress" (scenario playlist, noisier traffic)
        self.speed: float = 1.0        # ticks per second
        self.strategy: str = MCMF
        self.seed: int = 42
        self.auto_pause: bool = False  # pause automatically when the router changes routes

        self._task: Optional[asyncio.Task] = None
        self._lock = asyncio.Lock()        # protects lifecycle changes
        self._step_lock = asyncio.Lock()   # one tick at a time
        self._active_connections: Set[WebSocket] = set()

        # Bounded decision history for the Inspector (frozen snapshots)
        self.history: collections.deque = collections.deque(maxlen=150)
        self.traffic = TrafficGenerator(self.seed)
        self._reset_state()

    # ------------------------------------------------------------------ state
    def _reset_state(self):
        self.step = 0
        self.sim_time_sec = 0
        self.scenario_key = "normal"
        self.scenario_tick = 0
        self.playlist_idx = 0
        self.scenario_phase = SCENARIOS["normal"].state(0).phase
        self.scenario_narration = SCENARIOS["normal"].state(0).narration

        # manual (user-injected) overrides, layered on top of the scenario
        self.manual_failed: Set[str] = set()
        self.manual_up: Set[str] = set()   # servers forced back up while a scenario has them down
        self.manual_congestion: Dict[Tuple[str, str], float] = {}
        self.manual_mult: Dict[str, float] = {}

        self.inputs: Optional[Dict[str, Any]] = None       # inputs used for the latest decision
        self.last_routing_result: Optional[Dict[str, Any]] = None
        self.last_plan_demands: Optional[Dict[str, float]] = None
        self.last_decision: Optional[Dict[str, Any]] = None
        self.last_explanation: Optional[Dict[str, Any]] = None
        self.previous_cost: float = 0.0
        self.history.clear()

        # Back-compat mirrors (used by status endpoints / older callers)
        self.current_demands: Dict[str, float] = dict(BASE_DEMANDS)
        self.failed_servers: List[str] = []
        self.congestion_spec: str = "none"
        self.cache_hit_ratio: Optional[float] = None
        self.last_decision_reason: str = "RESET"

    # ------------------------------------------------------------- websocket
    async def connect_client(self, websocket: WebSocket):
        await websocket.accept()
        self._active_connections.add(websocket)
        await websocket.send_json({"type": "INIT_STATE", "data": self.get_telemetry_snapshot()})

    def disconnect_client(self, websocket: WebSocket):
        self._active_connections.discard(websocket)

    async def broadcast(self, message: Dict[str, Any]):
        dead = set()
        for ws in self._active_connections:
            try:
                await ws.send_json(message)
            except Exception:
                dead.add(ws)
        self._active_connections.difference_update(dead)

    async def _broadcast_status(self, note: Optional[str] = None):
        await self.broadcast({"type": "STATUS_CHANGE", "status": self.status, "data": self.get_status(), "note": note})

    # -------------------------------------------------------------- lifecycle
    async def start(self, mode: str = "normal", speed: float = 1.0, strategy: str = MCMF, seed: int = 42):
        async with self._lock:
            if self.status == "running":
                return self.get_status()
            if self.status == "stopped":
                self.seed = seed
                self.traffic.reset(seed)
                if mode != self.mode:
                    self._enter_mode(mode)
            self.speed = max(0.5, min(10.0, speed))
            self.strategy = strategy
            self.status = "running"
            if self._task is None or self._task.done():
                self._task = asyncio.create_task(self._simulation_loop())
        await self._broadcast_status()
        return self.get_status()

    async def pause(self):
        async with self._lock:
            if self.status == "running":
                self.status = "paused"
        await self._broadcast_status()
        return self.get_status()

    async def resume(self):
        async with self._lock:
            if self.status in ("paused", "stopped"):
                self.status = "running"
                if self._task is None or self._task.done():
                    self._task = asyncio.create_task(self._simulation_loop())
        await self._broadcast_status()
        return self.get_status()

    async def reset(self):
        async with self._lock:
            self.status = "stopped"
            if self._task and not self._task.done():
                self._task.cancel()
            self._task = None
            self.mode = "normal"
            self.strategy = MCMF
            self.traffic.reset(self.seed)
            self._reset_state()
        await self.broadcast({"type": "RESET_STATE", "data": self.get_telemetry_snapshot()})
        return self.get_status()

    def _enter_mode(self, mode: str):
        self.mode = mode
        self.manual_failed.clear()
        self.manual_up.clear()
        self.manual_congestion.clear()
        self.manual_mult.clear()
        if mode == "stress":
            self.playlist_idx = 0
            self.scenario_key = STRESS_PLAYLIST[0]
            self.scenario_tick = STRESS_SKIP_LEAD_IN
        else:
            self.scenario_key = "normal"
            self.scenario_tick = 0

    async def update_config(self, mode: Optional[str] = None, speed: Optional[float] = None,
                            strategy: Optional[str] = None, auto_pause: Optional[bool] = None):
        replan = False
        async with self._lock:
            if mode:
                self._enter_mode(mode)
                replan = True
            if speed:
                self.speed = max(0.5, min(10.0, speed))
            if strategy and strategy != self.strategy:
                self.strategy = strategy
                replan = True
            if auto_pause is not None:
                self.auto_pause = bool(auto_pause)
        if replan:
            await self._step()
        await self.broadcast({"type": "CONFIG_CHANGE", "data": self.get_status()})
        return self.get_status()

    async def set_scenario(self, key: str) -> Dict[str, Any]:
        """Start a scripted scenario from its beginning (normal-mode traffic)."""
        if key not in SCENARIOS:
            raise ValueError(f"Unknown scenario '{key}'")
        async with self._lock:
            self._enter_mode("normal")
            self.scenario_key = key
            self.scenario_tick = 0
        await self._step()
        await self.broadcast({"type": "CONFIG_CHANGE", "data": self.get_status()})
        return self.get_status()

    def list_scenarios(self) -> List[Dict[str, Any]]:
        return list_scenarios()

    # ------------------------------------------------------- manual events
    @staticmethod
    def _default_congested_server(region: str) -> str:
        local = f"{region} Server"
        if local in EDGE_SERVERS:
            return local
        # region without its own server (Hyderabad): congest its cheapest edge link
        return min(EDGE_SERVERS, key=lambda s: LINKS_SPEC[(region, s)]["base_latency"])

    async def inject_event(self, event_type: str, target: str, value: float = 1.0):
        async with self._lock:
            if event_type in ("server_failure", "fail"):
                self.manual_up.discard(target)
                self.manual_failed.add(target)
            elif event_type in ("server_recovery", "recover"):
                self.manual_failed.discard(target)
                self.manual_up.add(target)
            elif event_type in ("traffic_spike", "spike"):
                if target in REGIONS:
                    self.manual_mult[target] = self.manual_mult.get(target, 1.0) * max(0.1, float(value))
            elif event_type == "congestion":
                region, _, server = target.partition(":")
                server = server or self._default_congested_server(region)
                if (region, server) in LINKS_SPEC:
                    if value and value > 0:
                        self.manual_congestion[(region, server)] = float(value)
                    else:
                        self.manual_congestion.pop((region, server), None)
            elif event_type == "clear_congestion":
                self.manual_congestion.clear()
            elif event_type == "clear_events":
                self.manual_failed.clear()
                self.manual_up.clear()
                self.manual_congestion.clear()
                self.manual_mult.clear()
        await self._step()
        return {"status": "injected", "event": event_type, "target": target, "value": value}

    # ------------------------------------------------------------ the tick
    def _next_inputs(self) -> Dict[str, Any]:
        """Advance the clock and build this tick's network state."""
        self.step += 1
        self.sim_time_sec += 1

        scen = SCENARIOS[self.scenario_key]
        st = scen.state(self.scenario_tick)
        self.scenario_phase, self.scenario_narration = st.phase, st.narration
        scenario_info = {
            "key": scen.key, "title": scen.title, "summary": scen.summary,
            "tick": self.scenario_tick, "duration": scen.duration,
            "phase": st.phase, "narration": st.narration, "mode": self.mode,
        }

        base = self.traffic.next_base_demands(self.sim_time_sec, self.mode)
        demands = {}
        for r in REGIONS:
            m = st.demand_mult.get(r, 1.0) * self.manual_mult.get(r, 1.0)
            demands[r] = float(round(base[r] * m))
        failed = sorted((set(st.failed) | self.manual_failed) - self.manual_up)
        congestion = dict(st.congestion)
        congestion.update(self.manual_congestion)
        cache = st.cache_override

        # advance scenario clock / decay manual spikes for the next tick
        self.scenario_tick += 1
        if scen.duration is not None and self.scenario_tick >= scen.duration:
            if self.mode == "stress":
                self.playlist_idx = (self.playlist_idx + 1) % len(STRESS_PLAYLIST)
                self.scenario_key = STRESS_PLAYLIST[self.playlist_idx]
                self.scenario_tick = STRESS_SKIP_LEAD_IN
            else:
                self.scenario_key = "normal"
                self.scenario_tick = 0
        for r in list(self.manual_mult):
            m = 1.0 + (self.manual_mult[r] - 1.0) * MANUAL_SPIKE_DECAY
            if abs(m - 1.0) < 0.01:
                del self.manual_mult[r]
            else:
                self.manual_mult[r] = m

        return {
            "demands": demands,
            "failed": failed,
            "congestion": congestion,
            "cache_override": cache,
            "strategy": self.strategy,
            "scenario": scenario_info,
        }

    async def _solve(self, inp: Dict[str, Any], allowed: Optional[str] = None, trace: bool = False,
                     strategy: Optional[str] = None) -> Dict[str, Any]:
        return await asyncio.to_thread(
            cpp_engine.run_dynamic,
            strategy or inp["strategy"],
            inp["demands"],
            inp["failed"],
            congestion_to_spec(inp["congestion"]),
            inp["cache_override"],
            trace,
            allowed,
        )

    async def _step(self):
        """Executes one simulation tick: new inputs -> routing decision -> snapshot -> broadcast."""
        async with self._step_lock:
            inp = self._next_inputs()
            snapshot = await self._decide_and_record(inp)

        await self.broadcast({"type": "LIVE_TICK", "data": self._tick_payload(snapshot)})

        if self.auto_pause and self.status == "running" and snapshot["decision"]["action"] == "REROUTE":
            self.status = "paused"
            await self._broadcast_status(note=f"Auto-paused at tick {snapshot['tick']}: {snapshot['explanation']['headline']}")
        return snapshot

    async def _decide_and_record(self, inp: Dict[str, Any]) -> Dict[str, Any]:
        prev_inputs, prev_routing = self.inputs, self.last_routing_result
        changes = detect_changes(prev_inputs, inp, self.last_plan_demands)

        optimal = await self._solve(inp)
        adopted, allowed, hold_check = optimal, None, None

        # Route-stability check (MCMF only): can we keep the routes we already use?
        if inp["strategy"] == MCMF and not changes["hard"] and prev_routing is not None:
            current = active_routes(prev_routing)
            spec = allowed_routes_spec(current)
            held = await self._solve(inp, allowed=spec)
            opt_cost = optimal.get("totalRoutingCost", 0.0)
            held_cost = held.get("totalRoutingCost", 0.0)
            gap = (held_cost - opt_cost) / opt_cost if opt_cost > 0 else 0.0
            kept = gap <= HOLD_COST_GAP and held.get("unservedTraffic", 0.0) <= optimal.get("unservedTraffic", 0.0) + 0.5
            hold_check = {
                "optimal_cost": round(opt_cost, 2),
                "held_cost": round(held_cost, 2),
                "gap_pct": round(gap * 100.0, 3),
                "threshold_pct": HOLD_COST_GAP * 100.0,
                "kept": kept,
                "routes_checked": [f"{r} -> {s}" for r, s in current],
            }
            if kept:
                adopted, allowed = held, spec

        old_routes = set(active_routes(prev_routing)) if prev_routing else set()
        new_routes = set(active_routes(adopted))
        if prev_routing is None:
            action = "INITIAL_PLAN"
        elif new_routes != old_routes:
            action = "REROUTE"          # the set of routes in use changed (incl. Origin starting/stopping)
        elif hold_check and hold_check["kept"]:
            action = "HOLD"             # same routes, only volumes changed
        else:
            action = "REOPTIMIZED"      # full re-optimisation, but it picked the same routes

        if action != "HOLD":
            self.last_plan_demands = dict(inp["demands"])

        explanation = build_explanation(
            action=action, strategy=inp["strategy"], changes=changes,
            prev_in=prev_inputs, cur_in=inp, prev_routing=prev_routing,
            routing=adopted, hold_check=hold_check,
        )
        cong_spec = congestion_to_spec(inp["congestion"])
        reason_code = action if action in ("HOLD", "INITIAL_PLAN") else \
            f"{action}:{changes['hard'][0]['type'] if changes['hard'] else (changes['notes'][0]['type'] if changes['notes'] else 'COST_GAP')}"
        decision = {
            "action": action,
            "reason_code": reason_code,
            "triggers": changes["hard"],
            "notes": changes["notes"],
            "hold_check": hold_check,
            "allowed_routes": allowed,
            "routes_before": sorted(f"{r} -> {s}" for r, s in old_routes),
            "routes_after": sorted(f"{r} -> {s}" for r, s in new_routes),
        }

        cost = adopted.get("totalRoutingCost", 0.0)
        cost_delta = cost - self.previous_cost if self.previous_cost > 0 else 0.0
        snapshot = self._build_snapshot(inp, adopted, decision, explanation, cost_delta)
        self.history.append(snapshot)

        # commit
        self.inputs = inp
        self.last_routing_result = adopted
        self.last_decision = decision
        self.last_explanation = explanation
        self.previous_cost = cost
        self.current_demands = dict(inp["demands"])
        self.failed_servers = list(inp["failed"])
        self.congestion_spec = cong_spec
        self.cache_hit_ratio = inp["cache_override"]
        self.last_decision_reason = reason_code
        return snapshot

    def _build_snapshot(self, inp, routing, decision, explanation, cost_delta) -> Dict[str, Any]:
        cong_spec = congestion_to_spec(inp["congestion"])
        candidates = self.compute_candidates_matrix(
            inp["demands"], inp["failed"], cong_spec, routing, inp["cache_override"])
        now = time.time()
        return {
            "snapshot_id": f"snap_t{self.step}_{int(now)}",
            "tick": self.step,
            "sim_time_sec": self.sim_time_sec,
            "timestamp": now,
            "strategy": inp["strategy"],
            "mode": self.mode,
            "scenario": inp["scenario"],
            "demands": dict(inp["demands"]),
            "total_demand": sum(inp["demands"].values()),
            "failed_servers": list(inp["failed"]),
            "congestion_spec": cong_spec,
            "congested_links": [{"region": r, "server": s, "delay_ms": d} for (r, s), d in sorted(inp["congestion"].items())],
            "cache_hit_ratio": inp["cache_override"],
            "decision_reason": decision["reason_code"],
            "decision": decision,
            "explanation": explanation,
            "new_allocation": routing.get("allocations", []),
            "routing": routing,
            "candidates_by_region": candidates,
            "region_routes": region_route_table(routing, inp["demands"], inp["congestion"], inp["cache_override"]),
            "regional_latency": regional_latency(routing, inp["congestion"]),
            "serverLoads": routing.get("serverLoads", {}),
            "serverUtilPct": routing.get("serverUtilPct", {}),
            "linkLoads": routing.get("linkLoads", {}),
            "linkUtilPct": routing.get("linkUtilPct", {}),
            "origin_spillover": routing.get("originTrafficRouted", 0.0),
            "total_cost": routing.get("totalRoutingCost", 0.0),
            "cost_delta": cost_delta,
            "average_latency": routing.get("averageLatencyMs", 0.0),
            "average_cost_per_req": routing.get("averageRoutingCostPerReq", 0.0),
        }

    def _tick_payload(self, s: Dict[str, Any]) -> Dict[str, Any]:
        """What the live dashboard receives every tick (the snapshot minus the heavy candidate table)."""
        routing = s["routing"]
        data = {k: v for k, v in s.items() if k != "candidates_by_region"}
        data.update({
            "step": s["tick"],
            "status": self.status,
            "speed": self.speed,
            "auto_pause": self.auto_pause,
            "total_routed": routing.get("totalTrafficRouted", 0.0),
            "unserved_demand": routing.get("unservedTraffic", 0.0),
            "solve_time_us": routing.get("executionTimeMicroseconds", 0),
        })
        return data

    async def step_forward(self) -> Dict[str, Any]:
        """Advances the simulation by exactly one tick and leaves it paused."""
        async with self._lock:
            self.status = "paused"
            if self._task and not self._task.done():
                self._task.cancel()
            self._task = None
        await self._step()
        await self._broadcast_status()
        return self.get_status()

    async def _simulation_loop(self):
        while self.status == "running":
            started = time.monotonic()
            try:
                await self._step()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                print(f"[Simulation Error] Step {self.step}: {e}")
            await asyncio.sleep(max(0.01, (1.0 / self.speed) - (time.monotonic() - started)))

    # ------------------------------------------------------------- inspector
    def _find_snapshot(self, tick: Optional[int]) -> Optional[Dict[str, Any]]:
        if tick is None:
            return self.history[-1] if self.history else None
        for s in self.history:
            if s["tick"] == tick:
                return s
        return None

    def get_history(self) -> List[Dict[str, Any]]:
        return [
            {
                "tick": s["tick"],
                "sim_time_sec": s["sim_time_sec"],
                "strategy": s["strategy"],
                "mode": s["mode"],
                "scenario": s["scenario"]["title"],
                "phase": s["scenario"]["phase"],
                "total_demand": s["total_demand"],
                "total_cost": s["total_cost"],
                "average_latency": s["average_latency"],
                "origin_spillover": s["origin_spillover"],
                "decision_reason": s["decision_reason"],
                "action": s["decision"]["action"],
                "headline": s["explanation"]["headline"],
                "failed_servers": s["failed_servers"],
                "has_congestion": (s["congestion_spec"] != "none"),
            }
            for s in self.history
        ]

    async def get_execution_trace(self, tick: Optional[int] = None) -> Dict[str, Any]:
        """
        Re-runs the C++ engine on a frozen snapshot with tracing switched on.
        The engine is deterministic, so the trace reproduces exactly the decision that was made
        (including the route restriction if that tick kept its routes).
        """
        snapshot = self._find_snapshot(tick)
        if snapshot is None:
            await self._step()
            snapshot = self.history[-1]

        trace_result = await asyncio.to_thread(
            cpp_engine.run_dynamic,
            snapshot["strategy"],
            snapshot["demands"],
            snapshot["failed_servers"],
            snapshot["congestion_spec"],
            snapshot["cache_hit_ratio"],
            True,
            snapshot["decision"].get("allowed_routes"),
        )
        trace = trace_result.get("trace") or {
            "strategy": snapshot["strategy"], "totalSteps": 0, "steps": [],
            "finalExplanation": trace_result.get("explanation", ""),
        }
        # The snapshot already holds the engine output for this tick; the trace re-run must match it.
        consistent = abs(trace_result.get("totalRoutingCost", 0.0) - snapshot["total_cost"]) < 0.01
        snap_out = dict(snapshot)
        snap_out["trace_consistent"] = consistent
        return {"snapshot": snap_out, "trace": trace, "routing": trace_result}

    async def replay_snapshot(self, strategy: str, tick: Optional[int] = None,
                              custom_demands: Optional[Dict[str, float]] = None,
                              custom_failed: Optional[List[str]] = None,
                              custom_congestion: Optional[str] = None) -> Dict[str, Any]:
        """Solves a frozen snapshot (optionally edited) with another algorithm, with full trace."""
        snap = self._find_snapshot(tick)
        demands = custom_demands or (snap["demands"] if snap else dict(self.current_demands))
        failed = custom_failed if custom_failed is not None else (snap["failed_servers"] if snap else list(self.failed_servers))
        congestion = custom_congestion if custom_congestion is not None else (snap["congestion_spec"] if snap else self.congestion_spec)
        cache = snap["cache_hit_ratio"] if snap else self.cache_hit_ratio

        trace_result = await asyncio.to_thread(
            cpp_engine.run_dynamic, strategy, demands, failed, congestion, cache, True)
        candidates = self.compute_candidates_matrix(demands, failed, congestion, trace_result, cache)
        now = time.time()
        replay_tick = snap["tick"] if snap else self.step
        return {
            "snapshot_id": f"snap_replay_t{replay_tick}_{int(now)}",
            "tick": replay_tick,
            "timestamp": now,
            "strategy": strategy,
            "demands": demands,
            "total_demand": sum(demands.values()),
            "failed_servers": failed,
            "congestion": congestion,
            "congestion_spec": congestion,
            "cache_hit_ratio": cache,
            "routing": trace_result,
            "trace": trace_result.get("trace", {}),
            "candidates_by_region": candidates,
        }

    async def benchmark_snapshot(self, tick: Optional[int] = None) -> Dict[str, Any]:
        """Runs every routing strategy on exactly the same frozen snapshot and compares them."""
        snap = self._find_snapshot(tick)
        if snap is None:
            await self._step()
            snap = self.history[-1]

        async def run(strategy):
            return strategy, await asyncio.to_thread(
                cpp_engine.run_dynamic, strategy, snap["demands"], snap["failed_servers"],
                snap["congestion_spec"], snap["cache_hit_ratio"], False)

        results = await asyncio.gather(*(run(s) for s in ALL_STRATEGIES))
        active_cap = sum(SERVERS_SPEC[s]["capacity"] for s in EDGE_SERVERS if s not in snap["failed_servers"])
        rows = []
        for strategy, r in results:
            rows.append(self._benchmark_row(strategy, r, active_cap))
        live_row = None
        if snap["decision"]["action"] == "HOLD":
            live_row = self._benchmark_row("Live plan (MCMF + route stability)", snap["routing"], active_cap)
        best = next(r["total_cost"] for r in rows if r["strategy"] == MCMF)
        for r in rows + ([live_row] if live_row else []):
            r["cost_vs_mcmf_pct"] = round((r["total_cost"] - best) / best * 100.0, 2) if best > 0 else 0.0
        return {
            "tick": snap["tick"],
            "scenario": snap["scenario"],
            "total_demand": snap["total_demand"],
            "failed_servers": snap["failed_servers"],
            "congested_links": snap["congested_links"],
            "cache_hit_ratio": snap["cache_hit_ratio"],
            "results": rows,
            "live_plan": live_row,
        }

    @staticmethod
    def _benchmark_row(strategy: str, r: Dict[str, Any], active_cap: float) -> Dict[str, Any]:
        loads = r.get("serverLoads", {})
        utils = [loads.get(s, 0.0) / SERVERS_SPEC[s]["capacity"] * 100.0 for s in EDGE_SERVERS]
        return {
            "strategy": strategy,
            "total_cost": round(r.get("totalRoutingCost", 0.0), 2),
            "cost_per_request": round(r.get("averageRoutingCostPerReq", 0.0), 3),
            "delivered": round(r.get("totalTrafficRouted", 0.0), 1),
            "edge_served": round(r.get("edgeTrafficRouted", 0.0), 1),
            "origin_served": round(r.get("originTrafficRouted", 0.0), 1),
            "unserved": round(r.get("unservedTraffic", 0.0), 1),
            "avg_latency_ms": round(r.get("averageLatencyMs", 0.0), 2),
            "max_server_util_pct": round(max(utils), 1) if utils else 0.0,
            "edge_capacity_used_pct": round(r.get("edgeTrafficRouted", 0.0) / active_cap * 100.0, 1) if active_cap else 0.0,
            "solve_time_us": r.get("executionTimeMicroseconds", 0),
        }

    # ---------------------------------------------------------------- status
    def get_status(self) -> Dict[str, Any]:
        scen = SCENARIOS[self.scenario_key]
        return {
            "status": self.status,
            "mode": self.mode,
            "speed": self.speed,
            "strategy": self.strategy,
            "seed": self.seed,
            "step": self.step,
            "sim_time_sec": self.sim_time_sec,
            "auto_pause": self.auto_pause,
            "scenario": {"key": scen.key, "title": scen.title, "tick": self.scenario_tick,
                         "duration": scen.duration, "phase": self.scenario_phase},
            "failed_servers": self.failed_servers,
            "congestion": self.congestion_spec,
            "connected_clients": len(self._active_connections),
        }

    def get_telemetry_snapshot(self) -> Dict[str, Any]:
        return {
            "status": self.get_status(),
            "demands": self.current_demands,
            "last_decision": self.last_decision_reason,
            "last_routing": self.last_routing_result,
            "latest": self._tick_payload(self.history[-1]) if self.history else None,
        }

    def compute_candidates_matrix(
        self,
        demands: Dict[str, float],
        failed_servers: List[str],
        congestion_spec: str,
        routing_result: Dict[str, Any],
        cache_hit_ratio: Optional[float] = None
    ) -> Dict[str, List[Dict[str, Any]]]:
        """
        Evaluates every configured destination (4 Edge Servers + Origin Fallback)
        for every configured region (Pune, Mumbai, Delhi, Bangalore, Hyderabad).
        Produces comprehensive network & server metrics, hard constraint eligibility,
        mathematical cost formula breakdowns, and final flow allocations.
        """
        result = {}
        allocations = routing_result.get("allocations", []) if routing_result else []
        server_loads = routing_result.get("serverLoads", {}) if routing_result else {}
        server_util_pct = routing_result.get("serverUtilPct", {}) if routing_result else {}

        # Congested links for this snapshot: {(region, server): extra delay ms}
        cong_map = parse_congestion_spec(congestion_spec)

        server_order = ["Pune Server", "Mumbai Server", "Delhi Server", "Bangalore Server", "Origin Server"]

        for region in ["Pune", "Mumbai", "Delhi", "Bangalore", "Hyderabad"]:
            reg_demand = demands.get(region, BASE_DEMANDS.get(region, 0.0))
            candidate_list = []

            for server in server_order:
                srv_info = SERVERS_SPEC[server]
                is_origin = srv_info["is_origin"]
                link_key = (region, server)
                link_info = LINKS_SPEC.get(link_key, {
                    "base_latency": 100.0,
                    "cost": 5.0,
                    "bw_capacity": 99999.0,
                    "hit_ratio": 0.0
                })

                # Server metrics
                server_healthy = (server not in failed_servers)
                server_total_cap = srv_info["capacity"]
                total_server_load = server_loads.get(server, 0.0)

                # Find allocated flow from this region to this server
                flow_allocated = 0.0
                for a in allocations:
                    if a.get("from") == region and a.get("to") == server:
                        flow_allocated += a.get("flow", 0.0)

                # Server's home region (e.g. Pune Server -> Pune)
                server_home_region = server.replace(" Server", "") if not is_origin else None

                # Compute own-region vs other-regions flow for this server
                own_region_flow = 0.0
                other_regions_flow = 0.0
                for a in allocations:
                    if a.get("to") == server:
                        a_from = a.get("from", "")
                        a_flow = a.get("flow", 0.0)
                        if server_home_region and a_from == server_home_region:
                            own_region_flow += a_flow
                        else:
                            other_regions_flow += a_flow

                # Compute server compute congestion surcharge & marginal band cost
                server_band_allocs = [a for a in allocations if a.get("from") == server and "Sink" in a.get("to", "")]
                server_compute_cost = sum(a.get("flow", 0.0) * a.get("unitCost", 0.0) for a in server_band_allocs)
                server_compute_surcharge = (server_compute_cost / total_server_load) if total_server_load > 0.0 else 0.0
                active_bands = [a for a in server_band_allocs if a.get("flow", 0.0) > 0.01]
                server_marginal_compute_cost = max([a.get("unitCost", 0.0) for a in active_bands], default=0.0)

                # Precise Server Load Decomposition (Task 2):
                # Projected Load = External Pre-Decision Load (0) + Own Regional Allocation + Other Regional Allocations
                external_pre_load = 0.0
                traffic_from_current_region = flow_allocated
                server_new_allocated = flow_allocated
                traffic_from_other_regions = max(0.0, total_server_load - flow_allocated) if not is_origin else 0.0
                total_newly_allocated = (own_region_flow + other_regions_flow) if not is_origin else flow_allocated
                server_projected_load = external_pre_load + total_newly_allocated

                if not server_healthy:
                    server_remaining_cap = 0.0
                elif is_origin:
                    origin_used = routing_result.get("originTrafficRouted", 0.0) if routing_result else 0.0
                    server_remaining_cap = max(0.0, server_total_cap - origin_used)
                else:
                    server_remaining_cap = max(0.0, server_total_cap - server_projected_load)

                server_projected_util_pct = (server_projected_load / server_total_cap * 100.0) if (not is_origin and server_total_cap > 0) else 0.0

                # Four explicit network link bandwidth values (Task 3 & 6):
                # 1. Physical link capacity
                # 2. Background carrier traffic (utilization %)
                # 3. New CDN allocation on this dedicated link
                # 4. Projected link usage and remaining bandwidth
                bw_cap = link_info["bw_capacity"]
                link_existing_load = 0.0  # Dedicated direct region-to-server interconnect
                link_new_allocated = flow_allocated
                link_projected_load = link_existing_load + link_new_allocated
                link_remaining_bw = max(0.0, bw_cap - link_projected_load) if not is_origin else 999999.0
                link_projected_util_pct = (link_projected_load / bw_cap * 100.0) if (not is_origin and bw_cap > 0) else 0.0

                # Congestion & Latency explanation (Task 6):
                # Effective Latency = Base Latency + Injected Transit Queueing Delay
                cong_delay = cong_map.get(link_key, 0.0)
                eff_latency = link_info["base_latency"] + cong_delay
                if cong_delay > 0.0:
                    bg_network_util = min(99.5, 60.0 + (cong_delay / 35.0) * 39.0)
                    cong_source = f"Injected transit carrier queueing / fiber delay on {region} -> {server} interconnect (+{cong_delay:.1f} ms added delay)"
                    eff_lat_formula = f"{link_info['base_latency']:.1f} ms (base fiber) + {cong_delay:.1f} ms (transit queueing) = {eff_latency:.1f} ms"
                else:
                    bg_network_util = 15.0
                    cong_source = "Nominal (Clear fiber transmission; 0.0 ms carrier queueing delay)"
                    eff_lat_formula = f"{link_info['base_latency']:.1f} ms (base fiber) + 0.0 ms = {eff_latency:.1f} ms"

                # Feasible capacity headroom available to this region:
                available_link_for_region = link_remaining_bw + link_new_allocated if not is_origin else 999999.0
                available_server_for_region = server_remaining_cap + server_new_allocated
                max_allocatable_traffic = min(available_link_for_region, available_server_for_region) if not is_origin else min(reg_demand, available_server_for_region)

                # Multi-factor cost formula: C = alpha * L + beta * B + (1 - H) * M (Task 7)
                alpha = 1.0
                beta = 1.5
                miss_penalty = 20.0
                hit_ratio = cache_hit_ratio if cache_hit_ratio is not None else link_info["hit_ratio"]

                latency_term = round(alpha * eff_latency, 2)
                bandwidth_term = round(beta * link_info["cost"], 2)
                cache_miss_term = round((1.0 - hit_ratio) * miss_penalty, 2)

                if is_origin:
                    unit_cost = origin_path_unit_cost(region)
                    scaled_cost = int(round(unit_cost * 100))
                    formula_str = (f"C_origin = {alpha}*({eff_latency:.1f} ms) + {beta}*({link_info['cost']:.1f}) "
                                   f"+ (1-0.00)*{miss_penalty:.0f} [always a miss] + 50.0 [origin compute] = {unit_cost:.2f} pts/req")
                else:
                    unit_cost = round(latency_term + bandwidth_term + cache_miss_term, 2)
                    scaled_cost = int(round(unit_cost * 100))
                    formula_str = f"C = {alpha}*({eff_latency:.1f}) + {beta}*({link_info['cost']:.1f}) + (1-{hit_ratio:.2f})*{miss_penalty:.0f} = {unit_cost:.2f} pts/req"

                # Hard Constraints, Partial Feasibility & Eligibility (Task 2):
                if not server_healthy:
                    eligibility = "EXCLUDED_OUTAGE"
                    exclusion_reason = "Server offline due to hardware outage (Available capacity = 0 req/s)"
                elif is_origin:
                    eligibility = "ORIGIN_FALLBACK"
                    exclusion_reason = f"Origin fallback tier (used only when edge capacity is exhausted; capacity {server_total_cap:,.0f} req/s, {server_remaining_cap:,.0f} left)"
                elif available_server_for_region <= 0.001:
                    eligibility = "EXCLUDED_CAPACITY"
                    exclusion_reason = "Server processing capacity completely saturated by competing ingress traffic"
                elif available_link_for_region <= 0.001:
                    eligibility = "EXCLUDED_BANDWIDTH"
                    exclusion_reason = "Link transit bandwidth capacity fully exhausted"
                elif max_allocatable_traffic < (reg_demand - 0.5):
                    eligibility = "PARTIALLY_FEASIBLE"
                    exclusion_reason = f"Candidate can only absorb part of regional demand (Max feasible: {round(max_allocatable_traffic):,} req/s of {round(reg_demand):,} req/s)"
                else:
                    eligibility = "ELIGIBLE"
                    exclusion_reason = f"Candidate fully feasible for 100% of demand (Headroom: {round(max_allocatable_traffic):,} req/s)"

                # Canonical candidate status directly tied to final allocation & feasibility (Task 2):
                if is_origin:
                    candidate_status = "ORIGIN FALLBACK" if flow_allocated > 0 else "NOT USED"
                elif not server_healthy or available_server_for_region <= 0.001 or available_link_for_region <= 0.001:
                    candidate_status = "INELIGIBLE"
                elif flow_allocated >= (reg_demand - 0.5) and flow_allocated > 0:
                    candidate_status = "SELECTED"
                elif flow_allocated > 0:
                    candidate_status = "PARTIALLY SELECTED"
                else:
                    candidate_status = "NOT SELECTED"

                alloc_pct = round((flow_allocated / reg_demand * 100.0), 1) if reg_demand > 0 else 0.0
                total_cost = round(flow_allocated * unit_cost, 2)

                effective_unit_cost = round(unit_cost + server_compute_surcharge, 2)
                effective_marginal_cost = round(unit_cost + server_marginal_compute_cost, 2)
                total_transit_cost = round(flow_allocated * unit_cost, 2)
                total_compute_cost = round(flow_allocated * server_compute_surcharge, 2)
                total_end_to_end_cost = round(total_transit_cost + total_compute_cost, 2)

                candidate_record = {
                    "region": region,
                    "server": server,
                    "is_origin": is_origin,
                    "server_healthy": server_healthy,
                    "candidate_status": candidate_status,
                    "server_home_region": server_home_region,
                    "server_total_capacity": server_total_cap,
                    "external_pre_decision_load": round(external_pre_load, 1),
                    "own_regional_allocation": round(own_region_flow, 1),
                    "other_regional_allocations": round(other_regions_flow, 1),
                    "existing_server_load_before_routing": round(external_pre_load, 1),
                    "traffic_from_current_region": round(traffic_from_current_region, 1),
                    "traffic_from_other_regions": round(traffic_from_other_regions, 1),
                    "total_newly_allocated_traffic": round(total_newly_allocated, 1),
                    "server_existing_load": round(traffic_from_other_regions, 1),
                    "server_new_allocated": round(traffic_from_current_region, 1),
                    "server_projected_load": round(server_projected_load, 1),
                    "server_remaining_capacity": round(server_remaining_cap, 1),
                    "server_utilization_pct": round(server_projected_util_pct, 1),
                    "server_compute_surcharge": round(server_compute_surcharge, 4),
                    "server_marginal_compute_surcharge": round(server_marginal_compute_cost, 2),
                    "effective_unit_cost": effective_unit_cost,
                    "effective_marginal_unit_cost": effective_marginal_cost,
                    "total_transit_cost": total_transit_cost,
                    "total_compute_cost": total_compute_cost,
                    "total_end_to_end_cost": total_end_to_end_cost,
                    "link_base_latency_ms": link_info["base_latency"],
                    "link_congestion_ms": cong_delay,
                    "link_effective_latency_ms": eff_latency,
                    "link_background_util_pct": round(bg_network_util, 1),
                    "link_congestion_source": cong_source,
                    "link_effective_latency_formula": eff_lat_formula,
                    "link_bandwidth_cost": link_info["cost"],
                    "link_bandwidth_capacity": bw_cap,
                    "link_existing_load": round(link_existing_load, 1),
                    "link_new_allocated": round(link_new_allocated, 1),
                    "link_projected_load": round(link_projected_load, 1),
                    "link_remaining_bandwidth": round(link_remaining_bw, 1),
                    "link_utilization_pct": round(link_projected_util_pct, 1),
                    "max_allocatable_traffic": round(max_allocatable_traffic, 1),
                    "cache_hit_ratio": hit_ratio,
                    "cost_formula": {
                        "alpha": alpha,
                        "beta": beta,
                        "miss_penalty": miss_penalty,
                        "effective_latency": eff_latency,
                        "latency_term": latency_term,
                        "bandwidth_rate": link_info["cost"],
                        "bandwidth_term": bandwidth_term,
                        "cache_hit_ratio": hit_ratio,
                        "cache_miss_term": cache_miss_term,
                        "transit_unit_cost": unit_cost,
                        "server_compute_surcharge": round(server_compute_surcharge, 4),
                        "server_marginal_surcharge": round(server_marginal_compute_cost, 2),
                        "effective_unit_cost": effective_unit_cost,
                        "effective_marginal_cost": effective_marginal_cost,
                        "unit_cost": unit_cost,
                        "scaled_cost": scaled_cost,
                        "unit": "pts/req (Multi-factor simulated cost points)",
                        "formula_string": formula_str,
                        "hard_constraints": [
                            f"Server Health: {'Online' if server_healthy else 'Hardware Outage'}",
                            f"Link Bandwidth Cap: {round(bw_cap):,} req/s",
                            f"Server Capacity Cap: {round(server_total_cap):,} req/s"
                        ],
                        "optimization_terms": [
                            f"Effective Latency (alpha=1.0): {latency_term:.2f} pts",
                            f"Transit Bandwidth Rate (beta=1.5): {bandwidth_term:.2f} pts",
                            f"Cache Miss Penalty (M=20.0): {cache_miss_term:.2f} pts",
                            f"Server Compute Congestion Surcharge (Bands 1-4): +{server_compute_surcharge:.2f} pts/req (Marginal: +{server_marginal_compute_cost:.2f})"
                        ],
                        "monitoring_metrics": [
                            f"Projected Server Load: {round(server_projected_load):,} / {round(server_total_cap):,} req/s ({server_projected_util_pct:.1f}%)",
                            f"Decomposition: Pre-Decision (0) + Own Region ({round(own_region_flow):,}) + Other Regions ({round(other_regions_flow):,}) = {round(server_projected_load):,} req/s",
                            f"Background Network Load: {round(bg_network_util, 1)}%"
                        ]
                    },
                    "eligibility": eligibility,
                    "exclusion_reason": exclusion_reason,
                    "flow_allocated": round(flow_allocated, 1),
                    "allocation_pct": alloc_pct,
                    "total_cost": total_cost,
                }
                candidate_list.append(candidate_record)

            result[region] = candidate_list

        return result


# Global singleton instance
simulation_manager = ContinuousSimulationManager()
