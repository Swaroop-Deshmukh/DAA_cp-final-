from typing import Optional
from pydantic import BaseModel, Field


class LiveStartRequest(BaseModel):
    mode: str = Field(
        default="normal",
        description="Simulation mode: 'normal' (smooth realistic) or 'stress' (volatility & outages)",
    )
    speed: float = Field(
        default=1.0,
        description="Speed multiplier: 1.0 (1 cycle/s), 2.0 (2 cycles/s), 5.0 (5 cycles/s)",
    )
    strategy: str = Field(
        default="Min-Cost Max-Flow",
        description="Routing strategy algorithm to execute",
    )
    seed: int = Field(
        default=42,
        description="Random seed for deterministic reproducible traffic generation",
    )


class LiveConfigRequest(BaseModel):
    mode: Optional[str] = Field(default=None, description="Updated mode")
    speed: Optional[float] = Field(default=None, description="Updated speed multiplier")
    strategy: Optional[str] = Field(default=None, description="Updated routing algorithm")
    auto_pause: Optional[bool] = Field(default=None, description="Pause automatically whenever routes change")


class LiveScenarioRequest(BaseModel):
    scenario: str = Field(description="Scenario key from GET /api/live/scenarios (e.g. 'server_outage')")


class LiveInjectRequest(BaseModel):
    event_type: str = Field(description="Event type: 'server_failure', 'server_recovery', 'traffic_spike', 'congestion', 'clear_congestion', 'clear_events'")
    target: str = Field(default="", description="Target server or region (e.g. 'Delhi Server', 'Mumbai'); for congestion 'Region' or 'Region:Server'")
    value: float = Field(default=1.5, description="Multiplier for spike or added latency for congestion")


class InspectorReplayRequest(BaseModel):
    tick: Optional[int] = Field(default=None, description="Recorded tick to replay")
    strategy: str = Field(default="Min-Cost Max-Flow", description="Strategy to evaluate snapshot with")
    demands: Optional[dict] = Field(default=None, description="Optional custom demands")
    failed_servers: Optional[list] = Field(default=None, description="Optional failed servers list")
    congestion: Optional[str] = Field(default=None, description="Optional congestion specification")

