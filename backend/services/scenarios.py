"""
Traffic generation and scripted demo scenarios.

Every tick the simulation asks two questions:
  1. How much traffic does each region send right now?   -> TrafficGenerator
  2. What is happening to the network right now?          -> Scenario.state(k)

TrafficGenerator produces smooth, realistic demand: a slow daily wave plus
correlated (AR(1)) noise, so consecutive ticks differ by ~1-2 %, not by random jumps.

A Scenario is a short scripted story (30-40 ticks) built from phases. Each phase says
which regions surge, which servers are down, which links are congested and what the
cache hit ratio is, plus a one-line narration shown on the dashboard.
"""

import math
import random
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Set, Tuple

from backend.services.network_spec import BASE_DEMANDS, REGIONS


# --------------------------------------------------------------------------- #
# Traffic generator
# --------------------------------------------------------------------------- #
class TrafficGenerator:
    DIURNAL_AMPLITUDE = 0.08   # +/- 8 % over one simulated "day"
    DIURNAL_PERIOD = 240       # ticks per simulated day
    AR_KEEP = 0.8              # how much of last tick's noise survives
    NOISE_SIGMA = {"normal": 0.008, "stress": 0.02}
    NOISE_CLIP = 0.08

    def __init__(self, seed: int = 42):
        self.reset(seed)

    def reset(self, seed: int = 42):
        self.rng = random.Random(seed)
        self.noise = {r: 0.0 for r in REGIONS}

    def next_base_demands(self, tick: int, mode: str) -> Dict[str, float]:
        """Demand before scenario effects: base * daily wave * (1 + correlated noise)."""
        sigma = self.NOISE_SIGMA.get(mode, 0.008)
        diurnal = 1.0 + self.DIURNAL_AMPLITUDE * math.sin(2.0 * math.pi * tick / self.DIURNAL_PERIOD)
        out = {}
        for r in REGIONS:
            n = self.AR_KEEP * self.noise[r] + self.rng.gauss(0.0, sigma)
            n = max(-self.NOISE_CLIP, min(self.NOISE_CLIP, n))
            self.noise[r] = n
            out[r] = BASE_DEMANDS[r] * diurnal * (1.0 + n)
        return out


# --------------------------------------------------------------------------- #
# Scenario model
# --------------------------------------------------------------------------- #
@dataclass
class ScenarioState:
    phase: str
    narration: str
    demand_mult: Dict[str, float] = field(default_factory=dict)
    failed: Set[str] = field(default_factory=set)
    congestion: Dict[Tuple[str, str], float] = field(default_factory=dict)
    cache_override: Optional[float] = None


@dataclass
class Scenario:
    key: str
    title: str
    summary: str          # what this scenario demonstrates
    duration: Optional[int]  # ticks; None = runs forever
    state_fn: Callable[[int], ScenarioState]

    def state(self, k: int) -> ScenarioState:
        return self.state_fn(k)

    def describe(self) -> Dict:
        return {"key": self.key, "title": self.title, "summary": self.summary, "duration": self.duration}


def _ramp(k: int, k0: int, k1: int, v0: float, v1: float) -> float:
    """Linear interpolation from v0 (at k0) to v1 (at k1)."""
    if k <= k0:
        return v0
    if k >= k1:
        return v1
    return v0 + (v1 - v0) * (k - k0) / float(k1 - k0)


CALM = "Traffic is at normal levels. Routes stay stable while demand moves only a little."


def _normal(k: int) -> ScenarioState:
    return ScenarioState("Steady traffic", "Normal day: demand follows a slow daily wave with small random changes. "
                                           "The router should keep its routes and only adjust volumes.")


def _flash_crowd(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 12:
        m = _ramp(k, 4, 12, 1.0, 2.3)
        return ScenarioState("Surge building",
                             "A live sports stream goes viral: Mumbai traffic is climbing fast.",
                             demand_mult={"Mumbai": m})
    if k < 24:
        return ScenarioState("Peak",
                             "Mumbai demand (~8,000 req/s) is more than the Mumbai link (5,000 req/s) can carry. "
                             "The router must spread Mumbai users across other servers.",
                             demand_mult={"Mumbai": 2.3})
    if k < 32:
        m = _ramp(k, 24, 32, 2.3, 1.0)
        return ScenarioState("Cooling down", "The event ends and Mumbai traffic falls back.",
                             demand_mult={"Mumbai": m})
    return ScenarioState("Recovered", "Demand is back to normal, so Mumbai users return to their local server.")


def _server_outage(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 20:
        return ScenarioState("Delhi Server down",
                             "Delhi Server has crashed. Its capacity is now 0, so every Delhi request "
                             "has to be served by another server.",
                             failed={"Delhi Server"})
    return ScenarioState("Delhi Server recovered",
                         "Delhi Server is back online. Its local route is the cheapest again, "
                         "so the router moves Delhi traffic back.")


def _link_congestion(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 20:
        return ScenarioState("Pune link congested",
                             "The Pune -> Pune Server link is congested (+35 ms). Its latency goes from 5 ms to 40 ms, "
                             "so its routing cost jumps and other servers become cheaper for Pune users.",
                             congestion={("Pune", "Pune Server"): 35.0})
    return ScenarioState("Congestion cleared",
                         "The congestion has cleared. Pune -> Pune Server is cheap again, so Pune traffic moves back.")


def _capacity_exhaustion(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    everyone = lambda m: {r: m for r in REGIONS}  # noqa: E731
    if k < 14:
        return ScenarioState("Festival rush",
                             "A national festival sale starts: traffic is rising in every region at once.",
                             demand_mult=everyone(_ramp(k, 4, 14, 1.0, 2.0)))
    if k < 26:
        return ScenarioState("Edge capacity exhausted",
                             "Total demand (~24,000 req/s) is more than all edge servers together can take "
                             "(20,500 req/s). The extra traffic has to go to the Origin Server.",
                             demand_mult=everyone(2.0))
    if k < 34:
        return ScenarioState("Rush ending", "Demand is falling; less traffic needs the Origin Server.",
                             demand_mult=everyone(_ramp(k, 26, 34, 2.0, 1.0)))
    return ScenarioState("Recovered", "All traffic fits on the edge servers again; Origin is no longer used.")


def _cache_warmup(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 6:
        return ScenarioState("Cache purged",
                             "A new content release cleared the caches. The cache hit ratio drops to 40 %, "
                             "so most requests miss and every edge route becomes more expensive.",
                             cache_override=0.40)
    if k < 24:
        h = round(_ramp(k, 6, 24, 0.40, 0.92), 2)
        return ScenarioState("Cache warming up",
                             f"Popular content is being cached again. Hit ratio is now {int(h * 100)} %, "
                             "so the cache-miss penalty and total cost keep dropping.",
                             cache_override=h)
    if k < 32:
        return ScenarioState("Cache warm",
                             "Caches are warm (92 % hit ratio). Costs are lower than before the purge.",
                             cache_override=0.92)
    return ScenarioState("Normal caching", "Cache hit ratios are back to their usual per-link values.")


def _cascading_failure(k: int) -> ScenarioState:
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 8:
        return ScenarioState("Mumbai Server down",
                             "Mumbai Server (the biggest server, 6,000 req/s) has failed. "
                             "Mumbai users are moved to Pune, Bangalore and Delhi servers.",
                             failed={"Mumbai Server"})
    if k < 26:
        m = _ramp(k, 8, 14, 1.0, 2.4)
        return ScenarioState("Pune surge during outage",
                             "While Mumbai Server is still down, Pune traffic more than doubles. The remaining servers fill up "
                             "and their links saturate, so some traffic has to use the Origin Server.",
                             demand_mult={"Pune": m}, failed={"Mumbai Server"})
    if k < 30:
        m = _ramp(k, 26, 30, 2.4, 1.0)
        return ScenarioState("Mumbai Server recovered",
                             "Mumbai Server is back and the Pune surge is ending. Traffic returns to edge servers.",
                             demand_mult={"Pune": m})
    return ScenarioState("Recovered", CALM)


def _beyond_capacity(k: int) -> ScenarioState:
    down = {"Pune Server", "Mumbai Server"}
    everyone = lambda m: {r: m for r in REGIONS}  # noqa: E731
    if k < 4:
        return ScenarioState("Baseline", CALM)
    if k < 8:
        return ScenarioState("Two servers down",
                             "Pune Server and Mumbai Server have failed. Only Delhi (4,500) and Bangalore (5,000) "
                             "remain, plus the Origin (6,000 req/s): 15,500 req/s in total.",
                             failed=down)
    if k < 26:
        m = _ramp(k, 8, 14, 1.0, 1.45)
        return ScenarioState("Demand beyond total capacity",
                             "Demand rises to ~17,400 req/s, more than everything still reachable (15,500 req/s). "
                             "Min-Cost Max-Flow now delivers the MAXIMUM possible flow; the rest cannot be served.",
                             demand_mult=everyone(m), failed=down)
    if k < 32:
        m = _ramp(k, 26, 32, 1.45, 1.0)
        return ScenarioState("Servers recovered",
                             "Pune and Mumbai servers are back and demand is falling. All traffic can be served again.",
                             demand_mult=everyone(m))
    return ScenarioState("Recovered", CALM)


SCENARIOS: Dict[str, Scenario] = {
    s.key: s
    for s in [
        Scenario("normal", "Normal day",
                 "Small, smooth demand changes. Shows that the router does not change routes for minor fluctuations.",
                 None, _normal),
        Scenario("flash_crowd", "Regional demand surge (Mumbai)",
                 "One region's demand more than doubles. Shows MCMF splitting one region's traffic over several servers.",
                 40, _flash_crowd),
        Scenario("server_outage", "Server outage and recovery (Delhi)",
                 "A server fails and later recovers. Shows automatic failover and traffic moving back.",
                 36, _server_outage),
        Scenario("link_congestion", "Network congestion (Pune link)",
                 "One link gets +35 ms delay. Shows rerouting because a path became more expensive, not because it failed.",
                 34, _link_congestion),
        Scenario("capacity_exhaustion", "Edge capacity exhausted (festival peak)",
                 "Total demand exceeds total edge capacity. Shows Origin Server spillover.",
                 40, _capacity_exhaustion),
        Scenario("cache_warmup", "Cache purge and warm-up",
                 "Cache hit ratio drops and recovers. Shows cost falling as the cache improves.",
                 36, _cache_warmup),
        Scenario("beyond_capacity", "Demand beyond total capacity (max-flow limit)",
                 "Two servers fail and demand rises above edge + Origin capacity. Shows the maximum flow and unserved traffic.",
                 36, _beyond_capacity),
        Scenario("cascading_failure", "Cascading failure (Mumbai down + Pune surge)",
                 "An outage and a surge at the same time. Shows several reroutes and Origin fallback together.",
                 36, _cascading_failure),
    ]
}

# Stress mode plays these one after another, with noisier traffic
STRESS_PLAYLIST: List[str] = [
    "link_congestion", "flash_crowd", "server_outage",
    "capacity_exhaustion", "cascading_failure", "beyond_capacity", "cache_warmup",
]


def list_scenarios() -> List[Dict]:
    return [s.describe() for s in SCENARIOS.values()]
