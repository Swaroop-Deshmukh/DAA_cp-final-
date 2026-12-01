from typing import Tuple
from fastapi import HTTPException

VALID_STRATEGIES = {
    "min-cost max-flow": "Min-Cost Max-Flow",
    "mcmf": "Min-Cost Max-Flow",
    "round robin": "Round Robin",
    "round_robin": "Round Robin",
    "rr": "Round Robin",
    "nearest server": "Nearest Server",
    "nearest_server": "Nearest Server",
    "ns": "Nearest Server",
    "greedy cost-based": "Greedy Cost",
    "greedy cost": "Greedy Cost",
    "greedy_cost": "Greedy Cost",
    "gc": "Greedy Cost",
    "edmonds-karp": "Edmonds-Karp",
    "edmonds_karp": "Edmonds-Karp",
    "edmonds karp": "Edmonds-Karp",
    "ek": "Edmonds-Karp",
}

def validate_and_normalize_strategy(strategy: str) -> str:
    key = strategy.strip().lower()
    if key not in VALID_STRATEGIES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid strategy '{strategy}'. Supported strategies: {list(set(VALID_STRATEGIES.values()))}",
        )
    return VALID_STRATEGIES[key]
