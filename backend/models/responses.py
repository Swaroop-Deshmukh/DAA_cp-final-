from typing import List, Dict, Optional, Any
from pydantic import BaseModel, Field, ConfigDict


class HealthResponse(BaseModel):
    status: str
    engine: str
    executable: str
    available: bool


class RegionInfo(BaseModel):
    name: str
    trafficDemand: float


class ServerInfo(BaseModel):
    name: str
    configuredCapacity: float
    availableCapacity: float
    isActive: bool


class LinkInfo(BaseModel):
    regionName: str
    serverName: str
    baseLatencyMs: float
    congestionLatencyMs: float
    effectiveLatencyMs: float
    bandwidthCost: float
    bandwidthCapacity: float
    cacheHitRatio: float


class NetworkResponse(BaseModel):
    totalDemand: float
    totalActiveCapacity: float
    regions: List[RegionInfo]
    servers: List[ServerInfo]
    links: List[LinkInfo]
