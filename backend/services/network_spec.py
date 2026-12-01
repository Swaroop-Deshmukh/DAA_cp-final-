"""
Single source of truth for the simulated CDN topology on the Python side.

These values mirror cpp-engine/main.cpp (createFullSampleNetwork / setupSampleLinks)
and the cost model in CostCalculator + Graph::buildFromNetwork. The C++ engine is
what actually routes traffic; Python uses these numbers only to describe and
explain the engine's decisions.
"""

REGIONS = ["Pune", "Mumbai", "Delhi", "Bangalore", "Hyderabad"]
EDGE_SERVERS = ["Pune Server", "Mumbai Server", "Delhi Server", "Bangalore Server"]
ORIGIN = "Origin Server"

# Baseline traffic per region (req/s)
BASE_DEMANDS = {
    "Pune": 2500.0,
    "Mumbai": 3500.0,
    "Delhi": 2000.0,
    "Bangalore": 2500.0,
    "Hyderabad": 1500.0,
}

SERVERS_SPEC = {
    "Pune Server": {"capacity": 5000.0, "is_origin": False},
    "Mumbai Server": {"capacity": 6000.0, "is_origin": False},
    "Delhi Server": {"capacity": 4500.0, "is_origin": False},
    "Bangalore Server": {"capacity": 5000.0, "is_origin": False},
    "Origin Server": {"capacity": 6000.0, "is_origin": True},
}

LINKS_SPEC = {
    ("Pune", "Pune Server"): {"base_latency": 5.0, "cost": 1.0, "bw_capacity": 4000.0, "hit_ratio": 0.85},
    ("Pune", "Mumbai Server"): {"base_latency": 12.0, "cost": 1.2, "bw_capacity": 4000.0, "hit_ratio": 0.80},
    ("Pune", "Delhi Server"): {"base_latency": 32.0, "cost": 2.5, "bw_capacity": 3000.0, "hit_ratio": 0.70},
    ("Pune", "Bangalore Server"): {"base_latency": 22.0, "cost": 1.8, "bw_capacity": 3500.0, "hit_ratio": 0.75},
    ("Pune", "Origin Server"): {"base_latency": 100.0, "cost": 5.0, "bw_capacity": 99999.0, "hit_ratio": 0.0},

    ("Mumbai", "Pune Server"): {"base_latency": 12.0, "cost": 1.2, "bw_capacity": 4000.0, "hit_ratio": 0.80},
    ("Mumbai", "Mumbai Server"): {"base_latency": 4.0, "cost": 1.0, "bw_capacity": 5000.0, "hit_ratio": 0.90},
    ("Mumbai", "Delhi Server"): {"base_latency": 28.0, "cost": 2.2, "bw_capacity": 3500.0, "hit_ratio": 0.70},
    ("Mumbai", "Bangalore Server"): {"base_latency": 24.0, "cost": 1.9, "bw_capacity": 3500.0, "hit_ratio": 0.75},
    ("Mumbai", "Origin Server"): {"base_latency": 100.0, "cost": 5.0, "bw_capacity": 99999.0, "hit_ratio": 0.0},

    ("Delhi", "Pune Server"): {"base_latency": 32.0, "cost": 2.5, "bw_capacity": 3000.0, "hit_ratio": 0.70},
    ("Delhi", "Mumbai Server"): {"base_latency": 28.0, "cost": 2.2, "bw_capacity": 3500.0, "hit_ratio": 0.75},
    ("Delhi", "Delhi Server"): {"base_latency": 6.0, "cost": 1.0, "bw_capacity": 4500.0, "hit_ratio": 0.85},
    ("Delhi", "Bangalore Server"): {"base_latency": 42.0, "cost": 3.0, "bw_capacity": 2500.0, "hit_ratio": 0.65},
    ("Delhi", "Origin Server"): {"base_latency": 100.0, "cost": 5.0, "bw_capacity": 99999.0, "hit_ratio": 0.0},

    ("Bangalore", "Pune Server"): {"base_latency": 22.0, "cost": 1.8, "bw_capacity": 3500.0, "hit_ratio": 0.75},
    ("Bangalore", "Mumbai Server"): {"base_latency": 24.0, "cost": 1.9, "bw_capacity": 3500.0, "hit_ratio": 0.75},
    ("Bangalore", "Delhi Server"): {"base_latency": 42.0, "cost": 3.0, "bw_capacity": 2500.0, "hit_ratio": 0.65},
    ("Bangalore", "Bangalore Server"): {"base_latency": 5.0, "cost": 1.0, "bw_capacity": 4500.0, "hit_ratio": 0.88},
    ("Bangalore", "Origin Server"): {"base_latency": 100.0, "cost": 5.0, "bw_capacity": 99999.0, "hit_ratio": 0.0},

    ("Hyderabad", "Pune Server"): {"base_latency": 16.0, "cost": 1.4, "bw_capacity": 3000.0, "hit_ratio": 0.80},
    ("Hyderabad", "Mumbai Server"): {"base_latency": 20.0, "cost": 1.6, "bw_capacity": 3000.0, "hit_ratio": 0.75},
    ("Hyderabad", "Delhi Server"): {"base_latency": 35.0, "cost": 2.6, "bw_capacity": 2500.0, "hit_ratio": 0.65},
    ("Hyderabad", "Bangalore Server"): {"base_latency": 15.0, "cost": 1.3, "bw_capacity": 3500.0, "hit_ratio": 0.82},
    ("Hyderabad", "Origin Server"): {"base_latency": 100.0, "cost": 5.0, "bw_capacity": 99999.0, "hit_ratio": 0.0},
}

# Central Origin capacity (req/s) - must match Network::originCapacity in C++.
# Finite on purpose: when demand exceeds edge capacity + this, the maximum flow is smaller than the demand.
ORIGIN_CAPACITY = 6000.0

# Cost model weights (must match CostCalculator calc(1.0, 1.5, 20.0, 100) in main.cpp)
ALPHA = 1.0          # weight on latency (ms)
BETA = 1.5           # weight on bandwidth price
MISS_PENALTY = 20.0  # cost of a cache miss
ORIGIN_COMPUTE_COST = 50.0                  # Origin -> Sink edge cost in Graph.cpp
SERVER_BAND_COSTS = [0.0, 6.0, 15.0, 60.0]  # server load bands 0-25-50-75-100 %


def link_unit_cost(region: str, server: str, congestion_ms: float = 0.0, cache_override=None) -> float:
    """Unit cost of the Region -> Server edge: C = alpha*L + beta*B + (1-H)*M (same as C++)."""
    spec = LINKS_SPEC[(region, server)]
    if server == ORIGIN:
        hit = 0.0  # Origin always fetches fresh content
    else:
        hit = cache_override if cache_override is not None else spec["hit_ratio"]
    latency = spec["base_latency"] + congestion_ms
    return round(ALPHA * latency + BETA * spec["cost"] + (1.0 - hit) * MISS_PENALTY, 2)


def origin_path_unit_cost(region: str) -> float:
    """Full cost of serving one request from Origin: link cost + origin compute cost."""
    return round(link_unit_cost(region, ORIGIN) + ORIGIN_COMPUTE_COST, 2)
